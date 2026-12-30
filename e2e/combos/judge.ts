import { relative, sep } from 'node:path';
import type { RunResult } from '../tco';
import { STEP, type Box, type Days, type Json } from './box';
import type { Cast, Facts } from './facts';
import { filesOf, worldOf, type World } from './world';

/** A state, made once: every combination works on a copy of it. */
export interface Built {
  box: Box;
  cast: Cast;
  /** The rows of the cast a user has to see, by day (`'own idle, copy done'`). A day left out has none. */
  shows: Partial<Record<keyof Days, string>>;
  world: World;
}

type Sign = '+' | '-' | '~';
/** A change the table allows: its sign, and the first words of the fact. */
export type Pattern = `${Sign}${string}`;

/** What a success of the command has to be true of, over what the rules below ask of every command. */
export type Claims = (answer: Json, after: World, built: Built) => Array<string | false>;

export interface Command {
  args: (built: Built) => string[];
  /** A command that reads: it writes nothing, and has no --dry-run or second time to look at. */
  reads?: true;
  /**
   * The facts a success may change: `+run today own` for one more, `-timer own` for one that goes, `~note own title` for
   * a field of one. A `+` or `-` is for one fact, a `#2` has to be spelled out, and `<now>` is the time of the command (`09:05`).
   */
  may?: Pattern[];
  /** Of `may`, what each time adds one more of by design (`duplicate`, `comment`): the second time may add it, and still loses nothing. */
  adds?: RegExp;
  /** What the second time comes to, when that is not a success. */
  again?: string;
  /** The IDs in the answer that are made anew each time, so that --dry-run has others. */
  makes?: string[];
  claims?: Claims;
}

/**
 * What a combination has to come to: a success or a refusal with this `code`, and the facts it may change over the
 * command's own. A refusal that has to write first says so: `says` is in its error, and each `+` of `may` is there.
 */
export interface Expected { code: 'ok' | string; may: Pattern[]; says?: RegExp; again?: string }

/** One of today's bugs: the issue, and each rule it breaks. The combination fails when it breaks others, or none. */
export interface StillFails { issue: string; breaks: string[]; expected: Expected }

/** A thing that is new or gone, or a field of one that changed. */
interface Change { key: string; field: string; sign: Sign }

const SAYS = { '+': 'is new', '-': 'is gone', '~': 'changed' };
const inWords = ({ key, field, sign }: Change): string => `${key}${field} ${SAYS[sign]}`;

const changedKeys = (before: Map<string, string>, after: Map<string, string>): string[] =>
  [...new Set([...before.keys(), ...after.keys()])].filter(key => before.get(key) !== after.get(key)).sort();

const changes = (before: Facts, after: Facts, now: number): Change[] => [...new Set([...before.keys(), ...after.keys()])].sort().flatMap<Change>(key => {
  const [was, is] = [before.get(key), after.get(key)];
  if (!is) return [{ key, field: '', sign: '-' }];
  const stamp = key.startsWith('slot ') ? 'updatedAt' : /^mark \S+ deleted /u.test(key) ? 'deletedAt' : /^mark \S+ hidden /u.test(key) ? 'hiddenAt' : undefined;
  if (!was) {
    const added: Change[] = [{ key, field: '', sign: '+' }];
    if (stamp && is[stamp] !== now) added.push({ key, field: ` ${stamp}`, sign: '~' });
    return added;
  }
  return [...new Set([...Object.keys(was), ...Object.keys(is)])].filter(field => {
    // A repeated move or deletion can refresh its stamp. A restore has to lift the mark as well.
    if (stamp && is[field] === now && (field === stamp || (field === 'timestamp' && stamp === 'deletedAt') ||
      (field === 'restoredAt' && was.isOn && !is.isOn))) return false;
    return JSON.stringify(was[field]) !== JSON.stringify(is[field]);
  })
    .map(field => ({ key, field: ` ${field}`, sign: '~' }));
});

/** The changes no pattern of `may` is for. The words of a `+` or `-` are the first ones of the fact; a `~` has the field too. */
function unexpected(found: Change[], patterns: Pattern[], now: number): Change[] {
  const may = patterns.map(pattern => pattern.replace('<now>', new Date(now + 9 * 3_600_000).toISOString().slice(11, 16)));
  const used = new Set<string>();
  return found.filter(({ key, field, sign }) => !may.some(pattern => {
    if (sign === '~') return pattern === `~${key}${field}`;
    if (!`${sign}${key} `.startsWith(`${pattern} `)) return false;
    const nth = key.match(/ #\d+$/u)?.[0];
    if ((nth !== undefined && !pattern.includes(nth)) || used.has(pattern)) return false;
    used.add(pattern);
    return true;
  }));
}

/** Rule 2 is about what a user did: runs with their times and comments, timers, comments. The rest is rule 3. */
const isRecord = ({ key, sign }: Change): boolean => sign !== '+' && /^(?:run|timer|comment|line|log) /u.test(key);

/** Where the answer of --dry-run is another than the command's, but for `makes`. The clock of both stands at the same time. */
function differences(dry: unknown, real: unknown, makes: string[], at = ''): string[] {
  if (JSON.stringify(dry) === JSON.stringify(real)) return [];
  if (typeof dry === 'object' && typeof real === 'object' && dry !== null && real !== null) {
    const keys = [...new Set([...Object.keys(dry), ...Object.keys(real)])].filter(key => !['dryRun', 'plannedWrites', ...makes].includes(key));
    return keys.flatMap(key => differences((dry as Json)[key], (real as Json)[key], makes, `${at}.${key}`));
  }
  return [`${at.slice(1)} ${JSON.stringify(dry)}, the command ${JSON.stringify(real)}`];
}

/** `ok`, or the `code` of the error; an answer that is not JSON, or has no code, is its own kind of failure. */
function outcome({ status, stdout, stderr }: RunResult): { code: string; answer: Json } {
  let answer: Json;
  try {
    answer = JSON.parse(stdout) as Json;
  } catch {
    return { code: `no JSON (exit ${status}): ${stdout}${stderr}`, answer: {} };
  }
  if (status === 0 && answer.success !== false) return { code: 'ok', answer };
  if (status !== 1) return { code: `a failure with exit ${status}`, answer };
  return { code: String(answer.code ?? 'a failure without a code'), answer };
}

const wrote = (before: Map<string, string>, box: Box): string[] => changedKeys(before, filesOf(box));

/** Which rules a combination broke, each with what broke it, and the error of the command for the reader. */
export interface Judged { broken: string[]; error: string }

/** The rules, the same for every combination. */
export async function judge(built: Built, command: Command, expected: Expected): Promise<Judged> {
  const box = built.box.copy();
  const args = command.args(built);
  const broken: string[] = [];
  const start = filesOf(box);

  // ⑥ A command that reads writes nothing, and neither does --dry-run, which answers as the command itself does.
  box.now += STEP;
  const rehearsed = command.reads ? null : outcome(await box.look(...args, '--dry-run'));
  if (wrote(start, box).length > 0) broken.push(`⑥ --dry-run wrote ${wrote(start, box).join(', ')}`);

  const before = filesOf(box);
  const { code, answer } = outcome(await box.look(...args));
  const files = wrote(before, box);
  const judged = { broken, error: String(answer.error ?? '') };
  if (code !== expected.code) broken.push(`① the answer is ${code}`);
  if (rehearsed && rehearsed.code !== code) broken.push(`⑥ --dry-run answers ${rehearsed.code}, the command ${code}`);
  else if (rehearsed) broken.push(...differences(rehearsed.answer, answer, [...command.makes ?? [], ...expected.says ? ['error'] : []]).map(text => `⑥ --dry-run answers ${text}`));
  if (command.reads) {
    if (files.length > 0) broken.push(`⑥ wrote ${files.join(', ')}`);
    if (code === 'ok') broken.push(...claimed(command, answer, built.world, { ...built, box }));
    return judged;
  }

  const outside = (path: string): boolean => !path.startsWith(relative(box.root, box.vault) + sep);
  for (const path of files.filter(outside)) broken.push(`③ wrote outside the vault: ${path}`);

  // ④ A refusal wrote nothing, unless its error says what it did write.
  const may = [...expected.may, ...code === 'ok' ? command.may ?? [] : []];
  if (code !== 'ok') {
    if (expected.says && !expected.says.test(String(answer.error))) broken.push('④ the error does not say what is written');
    if (!expected.says && files.length > 0) broken.push(`④ failed and wrote ${files.join(', ')}`);
    if (!expected.says && files.length === 0) return judged;
  }

  const after = files.length === 0 ? built.world : await worldOf(box, built.cast);
  // ② ③ Nothing else changed: not a record of the user's, not another task, day or row.
  const found = changes(built.world.facts, after.facts, box.now);
  broken.push(...unexpected(found, may, box.now).map(change => `${isRecord(change) ? '②' : '③'} ${inWords(change)}`));
  // ① The files, list, show and log say what the answer says, and the same as each other.
  broken.push(...after.disagreements.filter(text => !built.world.disagreements.includes(text)).map(text => `① ${text}`));
  if (code !== 'ok') {
    const missing = expected.may.filter(pattern => pattern.startsWith('+') && !found.some(({ key, sign }) => sign === '+' && `${key} `.startsWith(`${pattern.slice(1)} `)));
    broken.push(...missing.map(pattern => `④ ${pattern.slice(1)} is not written`));
    return judged;
  }
  broken.push(...claimed(command, answer, after, built));

  // ⑤ A second time neither doubles nor loses anything.
  const between = filesOf(box);
  const second = outcome(await box.run(...args));
  const again = expected.again ?? command.again ?? 'ok';
  if (second.code !== again) broken.push(`⑤ the second time, the answer is ${second.code}`);
  const repeated = wrote(between, box);
  if (repeated.length > 0 && second.code !== 'ok') broken.push(`⑤ the second time, failed and wrote ${repeated.join(', ')}`);
  else if (repeated.length > 0) {
    for (const path of repeated.filter(outside)) broken.push(`⑤ the second time, wrote outside the vault: ${path}`);
    const more = may.filter(pattern => command.adds?.test(pattern));
    // A second duplicate is `#2`, by design.
    const twice = changes(after.facts, (await worldOf(box, built.cast)).facts, box.now).map(change => (command.adds ? { ...change, key: change.key.replace(/ #\d+$/u, '') } : change));
    broken.push(...unexpected(twice, more, box.now).map(change => `⑤ the second time, ${inWords(change)}`));
  }
  return judged;
}

const claimed = (command: Command, answer: Json, after: World, built: Built): string[] =>
  (command.claims?.(answer, after, built) ?? []).filter(text => text !== false).map(text => `① ${text}`);

/** Null when the combination is as the table says, or what to tell the reader of a failed check. */
export function verdict(cell: Expected | StillFails, { broken, error }: Judged): string | null {
  const broke = [...broken, ...error === '' ? [] : [`(${error})`]].join('\n');
  if (!('issue' in cell)) return broken.length === 0 ? null : broke;
  if (broken.length === 0) return `${cell.issue} no longer breaks this combination. Take its stillFails mark out of the table.`;
  const same = JSON.stringify([...broken].sort()) === JSON.stringify([...cell.breaks].sort());
  return same ? null : `This fails, though not the way ${cell.issue} does.\nThe table has:\n${cell.breaks.join('\n')}\nIt broke:\n${broke}`;
}
