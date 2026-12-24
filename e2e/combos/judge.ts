import type { RunResult } from '../tco';
import type { Box, Json } from './box';
import { changedKeys, DAY_NAMES, filesOf, worldOf, type Cast, type Facts, type World } from './world';

/** A state, made once: every combination works on a copy of it. */
export interface Built {
  box: Box;
  cast: Cast;
  /** The rows of the cast a user has to see, by day (`'own idle, copy done'`). A day left out has none. */
  shows: Partial<Record<(typeof DAY_NAMES)[number], string>>;
  world: World;
}

/** What a success of the command has to be true of, over what the rules below ask of every command. */
export type Claims = (answer: Json, after: World, built: Built) => Array<string | false>;

export interface Command {
  args: (built: Built) => string[];
  /** A command that reads: it writes nothing, and has no --dry-run or second time to look at. */
  reads?: true;
  /** The facts a success may change: `+run today own` one that was not there, `-timer own` one that goes, `row today own` either way. */
  may?: string[];
  /** Each time adds one more, by design (`duplicate`, `comment`): the second time may add, and still loses nothing. */
  adds?: true;
  claims?: Claims;
}

/**
 * What a combination has to come to: a success or a refusal with this `code`, and the facts it may change over the
 * command's own. A refusal that wrote says so: `says` has to be in its error.
 */
export interface Expected { code: 'ok' | string; may: string[]; says?: RegExp }

/** One of today's bugs: the issue, and each rule it breaks. The combination fails when it breaks others, or none. */
export interface StillFails { issue: string; breaks: string[]; expected: Expected }

/** A fact as a pattern names it: the words of the pattern are the first ones of the fact. */
const covers = (pattern: string, sign: '+' | '-' | '~', key: string): boolean => {
  const only = /^[+~-]/u.test(pattern) ? pattern[0] : null;
  const words = only === null ? pattern : pattern.slice(1);
  return (only === null || only === sign) && (key === words || key.startsWith(`${words} `));
};

interface Change { key: string; sign: '+' | '-' | '~' }

const SAYS = { '+': 'is new', '-': 'is gone', '~': 'changed' };
const changes = (before: Facts, after: Facts): Change[] => changedKeys(before, after)
  .map(key => ({ key, sign: before.has(key) ? after.has(key) ? '~' : '-' : '+' }));

/** Rule 2 is about what a user did: runs with their times and comments, timers, comments. The rest is rule 3. */
const isRecord = ({ key, sign }: Change): boolean => sign !== '+' && /^(?:run|timer|comment|line) /u.test(key);

const unexpected = (before: Facts, after: Facts, may: string[]): string[] => changes(before, after)
  .filter(({ key, sign }) => !may.some(pattern => covers(pattern, sign, key)))
  .map(change => `${isRecord(change) ? '②' : '③'} ${change.key} ${SAYS[change.sign]}`);

/** `ok`, or the `code` of the error; an answer that is not JSON, or has no code, is its own kind of failure. */
function outcome({ status, stdout, stderr }: RunResult): { code: string; answer: Json } {
  let answer: Json;
  try {
    answer = JSON.parse(stdout) as Json;
  } catch {
    return { code: `no JSON (exit ${status}): ${stdout}${stderr}`, answer: {} };
  }
  if (status === 0 && answer.success !== false) return { code: 'ok', answer };
  return { code: status === 0 ? 'a failure with exit 0' : String(answer.code ?? 'a failure without a code'), answer };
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
  const rehearsed = command.reads ? null : outcome(await box.look(...args, '--dry-run'));
  if (wrote(start, box).length > 0) broken.push(`⑥ --dry-run wrote ${wrote(start, box).join(', ')}`);

  const before = filesOf(box);
  const { code, answer } = outcome(await box.run(...args));
  const files = wrote(before, box);
  const judged = { broken, error: String(answer.error ?? '') };
  if (code !== expected.code) broken.push(`① the answer is ${code}`);
  if (rehearsed && rehearsed.code !== code) broken.push(`⑥ --dry-run answers ${rehearsed.code}, the command ${code}`);
  if (command.reads) {
    if (files.length > 0) broken.push(`⑥ wrote ${files.join(', ')}`);
    if (code === 'ok') broken.push(...claimed(command, answer, built.world, built));
    return judged;
  }

  // ④ A refusal wrote nothing, unless its error says what it did write.
  const may = [...expected.may, ...code === 'ok' ? command.may ?? [] : []];
  if (code !== 'ok') {
    if (files.length === 0) return judged;
    if (!expected.says?.test(String(answer.error))) broken.push(`④ failed and wrote ${files.join(', ')}`);
  }

  const after = files.length === 0 ? built.world : await worldOf(box, built.cast);
  // ② ③ Nothing else changed: not a record of the user's, not another task, day or row.
  broken.push(...unexpected(built.world.facts, after.facts, may));
  // ① The files, list, show and log say what the answer says, and the same as each other.
  broken.push(...after.disagreements.filter(text => !built.world.disagreements.includes(text)).map(text => `① ${text}`));
  if (code !== 'ok') return judged;
  broken.push(...claimed(command, answer, after, built));

  // ⑤ A second time neither doubles nor loses anything.
  const between = filesOf(box);
  const second = outcome(await box.run(...args));
  if (wrote(between, box).length > 0) {
    const again = changes(after.facts, (await worldOf(box, built.cast)).facts);
    const more = command.adds && second.code === 'ok' ? command.may ?? [] : [];
    broken.push(...again.filter(({ key, sign }) => sign === '-' || !more.some(pattern => covers(pattern, sign, key.replace(/ #\d+$/u, ''))))
      .map(({ key, sign }) => `⑤ the second time, ${key} ${SAYS[sign]}`));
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
