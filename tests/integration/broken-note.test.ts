import { appendFileSync } from 'node:fs';
import { createServices } from '../../src/cli';
import { TRIES } from '../../src/services/RunningTaskService';
import { VaultService, type VaultFileSnapshot } from '../../src/services/VaultService';
import { WritePlan } from '../../src/utils/writePlan';
import { at, type CommandRun, ExecutionSandbox, LOG } from './execution-sandbox';

// LEV-780: the note of a timer or of a finished run has frontmatter that is not YAML, so tco cannot tell its project.
// The command saves what it would save, copies to no project note (nor to that of another note with the taskId), and
// says so. Only `tco comment` beside a note with a project writes nothing (LEV-708).

const DAY = '2026-02-26';
const ID = 'tc-task-broken-1';
const NOTE = 'TaskChute/Task/B.md';
const OTHER = 'TaskChute/Task/M.md';
const PROJECT = 'TaskChute/Projects/Record.md';
const TIMERS = `${LOG}/running-task.json`;
const STATE = `${LOG}/2026-02-state.json`;
const TEXT = '確認済み';
const START = at(DAY, '09:00:00');
const NOW = at(DAY, '09:30:00');

const note = (title: string, project = true, date = DAY): string =>
  ['---', `taskId: ${ID}`, `title: ${title}`, `target_date: "${date}"`, ...project ? ['project: "[[Record]]"'] : [], 'tags: [task]', '---', ''].join('\n');
const GOOD = note('B');
const BROKEN: Record<string, string> = { 'a quote left open': note('"cut'), 'a colon in the title': note('a: b') };
const QUOTE = BROKEN['a quote left open'];

/** The notes beside the broken one. */
const BESIDE = {
  'no other note': undefined,
  'a note without a project': note('M', false),
  'a note of another day without a project': note('M', false, '2026-03-20'),
  'a copy, broken as it is': QUOTE,
  'a note with a project': note('M'),
  'a note of another day with a project': note('M', true, '2026-03-20'),
};
type Beside = keyof typeof BESIDE;
const WITH_PROJECT: Beside[] = ['a note with a project', 'a note of another day with a project'];
const WITHOUT_PROJECT = (Object.keys(BESIDE) as Beside[]).filter(name => !WITH_PROJECT.includes(name));

describe('a note whose frontmatter is not YAML', () => {
  const box = new ExecutionSandbox();
  let id: string;

  beforeEach(async () => {
    await box.setUp();
    await box.write(PROJECT, '# Record\n\n## ログ\n\n## 手書き\n');
    await box.write(NOTE, GOOD);
  });
  afterEach(() => box.tearDown());

  async function timing(beside: Beside = 'no other note', broken = QUOTE): Promise<void> {
    id = (await box.start(ID, START)).body.instanceId as string;
    expect(id).toEqual(expect.any(String));
    await breakNote(beside, broken);
  }
  async function breakNote(beside: Beside, broken = QUOTE): Promise<void> {
    await box.write(NOTE, broken);
    const other = BESIDE[beside];
    if (other) await box.write(OTHER, other);
  }

  const comments = async (): Promise<unknown[]> => (await box.readJson<{ days: Record<string, { comments?: unknown[] }> }>(STATE)).days[DAY].comments ?? [];
  const timers = async () => (await box.services()).runningTaskService.listAll();
  const runs = async () => (await box.log(DAY, NOW)).body.executions as Array<Record<string, unknown>>;
  /** The files under the vault that are not as they were. */
  async function changedSince(before: Awaited<ReturnType<typeof box.files>>): Promise<string[]> {
    const after = await box.files();
    return [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path)?.content !== after.get(path)?.content);
  }
  const warned = (saved: string, changes = saved === REVIEW_SAVED) => [{
    code: 'invalid-frontmatter',
    path: NOTE,
    message: expect.stringMatching(new RegExp(`^${saved}: do not run the command again\\. .*could not parse the frontmatter of ${NOTE}.*copied the comment to no project note this time\\. .*look in its note ${changes ? 'for' : 'first, and add the comment by hand only if it is not there\\.$'}`, 'u')) as string,
  }];
  const COMMENT_SAVED = 'The comment is saved with the task';
  const RUN_SAVED = 'The run is saved in the execution log with its comment, and its timer is stopped';
  const REVIEW_SAVED = 'The review is saved in the execution log';

  /** The command did what it does, wrote no note, and warned with `warnings` alone. */
  async function saves(run: () => Promise<CommandRun>, warnings?: unknown): Promise<void> {
    const before = await box.files();
    const { exitCode, body } = await run();
    expect({ exitCode, success: body.success, error: body.error }).toEqual({ exitCode: undefined, success: true, error: undefined });
    expect(body.warnings).toEqual(warnings);
    const changed = await changedSince(before);
    expect(changed).not.toEqual([]);
    expect(changed.filter(path => /TaskChute\/(Task|Projects)\//u.test(path))).toEqual([]);
  }

  describe.each(['running', ID, 'title:M'])('given %s', selector => {
    // A title tells a note only when that note parses.
    const told = (names: Beside[]) => names.filter(name => selector !== 'title:M' || BESIDE[name]?.includes('title: M'));

    it.each(told(WITHOUT_PROJECT))('comment saves the text once and warns, beside %s', async beside => {
      await timing(beside);

      await saves(() => box.comment(selector, TEXT, NOW), warned(COMMENT_SAVED));

      expect(await comments()).toEqual([expect.objectContaining({ text: TEXT, instanceId: id })]);
    });

    it.each(told(WITH_PROJECT))('comment writes nothing, for the project may be the timed one\'s, beside %s', async beside => {
      await timing(beside);
      const before = await box.files();

      expect(await box.comment(selector, TEXT, NOW)).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });

      expect(await box.files()).toEqual(before);
    });

    it.each(told(['no other note', ...WITH_PROJECT]))('stop logs the run with its text, drops the timer and warns, beside %s', async beside => {
      await timing(beside);

      await saves(() => box.stop(selector, NOW, undefined, { comment: TEXT }), warned(RUN_SAVED));

      expect(await runs()).toEqual([expect.objectContaining({ taskId: ID, instanceId: id, executionComment: TEXT })]);
      expect(await timers()).toEqual([]);
    });

    it.each(told(['no other note', 'a note with a project']))('stop without a comment warns of nothing, beside %s', async beside => {
      await timing(beside);
      await saves(() => box.stop(selector, NOW, undefined, { focus: '4' }));
      expect(await runs()).toEqual([expect.objectContaining({ instanceId: id, focusLevel: 4 })]);
      expect(await timers()).toEqual([]);
    });
  });

  it.each(Object.keys(BROKEN))('comment warns however often the note was read before: %s', async name => {
    await timing('a copy, broken as it is', BROKEN[name]);
    await box.list(DAY);

    await saves(() => box.comment('running', TEXT, NOW), warned(COMMENT_SAVED));
    await saves(() => box.comment('running', TEXT, NOW), warned(COMMENT_SAVED));

    expect(await comments()).toHaveLength(2);
  });

  it.each(['no other note', ...WITH_PROJECT] as Beside[])('review changes the run\'s text and warns, beside %s', async beside => {
    id = (await box.start(ID, START)).body.instanceId as string;
    await box.stop(ID, NOW, DAY, { comment: 'before' });
    await breakNote(beside);

    await saves(() => box.review(ID, NOW, { comment: TEXT }), warned(REVIEW_SAVED));
    expect(await runs()).toEqual([expect.objectContaining({ instanceId: id, executionComment: TEXT })]);

    await saves(() => box.review(ID, NOW, { focus: '4' }));
    expect(await runs()).toEqual([expect.objectContaining({ instanceId: id, executionComment: TEXT, focusLevel: 4 })]);
  });

  describe('the project note, once a person did as the warning of review says', () => {
    const BEFORE = '前の感想';
    const line = (comment: string) => `        - ✓ ${comment}\n`;
    const entries = (projectNote: string) => projectNote.split('\n').filter(text => text.trim().startsWith('- ✓')).map(text => text.trim().slice('- ✓'.length).trim());

    /**
     * What a person makes of the note who has the message and the note alone ('' as `next` when cleared). The message
     * says which lines may be this run's: the ✓ ones, or, when it does not say, any comment. Of one the person thinks
     * it is the run's; of more, none can be told from the others. The lines indented under it go with it only when the
     * message says so.
     */
    function follow(message: string, projectNote: string, next: string): string {
      const lines = projectNote.split('\n');
      const mayBeOurs = /on a ✓ line/u.test(message) ? /^\s+- ✓ /u : /^\s+- (✓|\d\d:\d\d) /u;
      const changes = next ? /\bin (its place|place of)\b/u.test(message) : /\btake the .*\bout\b/u.test(message);
      const ours = changes ? lines.filter(text => mayBeOurs.test(text)) : [];
      if (ours.length > 1 && /If you cannot tell, change nothing/u.test(message)) return projectNote;
      if (ours.length > 0) {
        const withLinesUnder = next ? /\bin place of that line and the lines of its comment under it\b/u : /\btake the line out together with them\b/u;
        const start = lines.indexOf(ours[0]);
        const indent = (text: string) => text.search(/\S/u);
        let end = start + 1;
        while (withLinesUnder.test(message) && indent(lines[end] ?? '') > indent(ours[0])) end += 1;
        return [...lines.slice(0, start), ...next ? [line(next).trimEnd()] : [], ...lines.slice(end)].join('\n');
      }
      const adds = /\badd\b/u.test(message) && (next !== '' || !/if you gave/iu.test(message));
      return adds && !projectNote.includes(line(next)) ? projectNote + line(next) : projectNote;
    }

    it.each<[string, { earlier?: string; next: string; has?: string; ends: string[] }]>([
      ['the one of before is there', { earlier: BEFORE, next: TEXT, has: BEFORE, ends: [TEXT] }],
      ['the new one is there already', { earlier: BEFORE, next: TEXT, has: TEXT, ends: [TEXT] }],
      ['neither is there', { earlier: BEFORE, next: TEXT, ends: [TEXT] }],
      ['the run had no comment', { next: TEXT, ends: [TEXT] }],
      ['the one cleared is there', { earlier: BEFORE, next: '', has: BEFORE, ends: [] }],
      ['the one cleared is not there', { earlier: BEFORE, next: '', ends: [] }],
    ])('has the comment of the run as it is saved: %s', async (_name, { earlier, next, has, ends }) => {
      await box.start(ID, START);
      await box.stop(ID, NOW, DAY, { comment: earlier });
      const copied = await box.readText(PROJECT);
      expect(entries(copied)).toEqual(earlier ? [earlier] : []);
      await box.write(PROJECT, copied.replace(line(BEFORE), has ? line(has) : ''));
      await breakNote('no other note');

      const { exitCode, body } = await box.review(ID, NOW, { comment: next });

      expect({ exitCode, success: body.success }).toEqual({ exitCode: undefined, success: true });
      expect(body.warnings).toEqual(warned(REVIEW_SAVED, earlier !== undefined));
      const [{ message }] = body.warnings as Array<{ message: string }>;
      if (earlier !== undefined) {
        expect(message).toMatch(/the comment of this run only, and leave every other line as it is/u);
        expect(message).toMatch(/earlier one may still be there/u);
      }
      expect(entries(follow(message, await box.readText(PROJECT), next))).toEqual(ends);
    });

    /** The comments of the project note, as they are after a person followed the last review. */
    async function afterReview(review: () => Promise<CommandRun>, next: string): Promise<string[]> {
      const { exitCode, body } = await review();
      expect({ exitCode, success: body.success }).toEqual({ exitCode: undefined, success: true });
      const [{ message }] = body.warnings as Array<{ message: string }>;
      return follow(message, await box.readText(PROJECT), next).split('\n').filter(text => /^\s+- (✓|\d\d:\d\d) /u.test(text)).map(text => text.trim());
    }

    it('keeps the comment made while the run went on, beside the first one after it', async () => {
      await box.start(ID, START);
      await box.comment(ID, 'memo', at(DAY, '09:21:00'));
      await box.stop(ID, NOW, DAY);
      await breakNote('no other note');

      expect(await afterReview(() => box.review(ID, NOW, { comment: TEXT }), TEXT)).toEqual(['- 09:21 memo', `- ✓ ${TEXT}`]);
    });

    it('keeps the comment of an earlier run of the day, beside the first one of the next', async () => {
      await box.start(ID, at(DAY, '08:00:00'));
      await box.stop(ID, at(DAY, '08:30:00'), DAY, { comment: BEFORE });
      const second = (await box.duplicate(ID, START)).body.instanceId as string;
      await box.start(ID, START, DAY, second);
      await box.stop(ID, NOW, DAY, {}, second);
      await breakNote('no other note');

      expect(await afterReview(() => box.review(ID, NOW, { comment: TEXT, instance: second }), TEXT)).toEqual([`- ✓ ${BEFORE}`, `- ✓ ${TEXT}`]);
    });

    it('has the new comment alone, when one was cleared before it and nobody took that out', async () => {
      await box.start(ID, START);
      await box.stop(ID, NOW, DAY, { comment: BEFORE });
      await breakNote('no other note');
      await box.review(ID, NOW, { comment: '' });

      expect(await afterReview(() => box.review(ID, NOW, { comment: TEXT }), TEXT)).toEqual([`- ✓ ${TEXT}`]);
    });

    it('has no line left of a comment of two lines that was cleared, and keeps the memo above it', async () => {
      const filled = (projectNote: string) => projectNote.split('\n').filter(text => text.trim() !== '');
      await box.start(ID, START);
      await box.comment(ID, 'memo', at(DAY, '09:21:00'));
      const memoAlone = filled(await box.readText(PROJECT));
      await box.stop(ID, NOW, DAY, { comment: `${BEFORE}\nmore` });
      const copied = await box.readText(PROJECT);
      expect(filled(copied).filter(text => !memoAlone.includes(text))).toEqual([`        - ✓ ${BEFORE}`, '            - more']);
      await breakNote('no other note');

      const { exitCode, body } = await box.review(ID, NOW, { comment: '' });

      expect({ exitCode, success: body.success }).toEqual({ exitCode: undefined, success: true });
      expect(body.warnings).toEqual(warned(REVIEW_SAVED));
      expect((await runs()).map(run => run.executionComment || '')).toEqual(['']);
      expect(await box.readText(PROJECT)).toBe(copied);
      const [{ message }] = body.warnings as Array<{ message: string }>;
      expect(filled(follow(message, copied, ''))).toEqual(memoAlone);
    });

    it('is not spoken of when --comment "" has nothing to clear', async () => {
      await box.start(ID, START);
      await box.stop(ID, NOW, DAY);
      await breakNote('no other note');
      await saves(() => box.review(ID, NOW, { comment: '' }));
    });
  });

  it.each(['hiddenRoutines', 'deletedInstances'])('comment writes nothing to a timer the board does not show: %s', async key => {
    await timing();
    const state = await box.readJson<{ days: Record<string, Record<string, unknown>> }>(STATE);
    state.days[DAY] = {
      hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {}, ...state.days[DAY],
      [key]: [{ path: NOTE, instanceId: id, ...key === 'deletedInstances' ? { deletionType: 'temporary', timestamp: NOW.getTime(), deletedAt: NOW.getTime() } : { hiddenAt: NOW.getTime() } }],
    };
    await box.writeJson(STATE, state);
    const before = await box.files();

    const run = await box.comment(ID, TEXT, NOW);

    expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'conflict' } });
    expect(run.body.error).toContain('is hidden or deleted there');
    expect(await box.files()).toEqual(before);
  });

  it('is on no list for all that', async () => {
    await timing('a copy, broken as it is');
    const shown = JSON.stringify(await box.list(DAY));
    expect(shown).not.toContain(NOTE);
    expect(shown).not.toContain(OTHER);
  });

  /** What a dry run says: only that the run without it would copy nothing either. Nothing is saved yet, nor to be put right by hand. */
  function warnsOfThePlan(warnings: Array<{ code: string; path: string; message: string }>): void {
    expect(warnings).toEqual([expect.objectContaining({ code: 'invalid-frontmatter', path: NOTE })]);
    expect(warnings[0].message).toMatch(/would copy nothing to a project note/u);
    expect(warnings[0].message).not.toMatch(/saved|stopped|by hand|\badd\b|look in|earlier/u);
  }

  it('a dry run of comment and stop warns too, writes nothing and leaves nothing to do by hand', async () => {
    await timing();
    const before = await box.files();
    const { commentService, taskExecutionService, vault } = await createServices(box.vault, new WritePlan(true));

    warnsOfThePlan((await commentService.commentOnRunning(ID, DAY, TEXT, NOW, vault)).warnings);
    warnsOfThePlan((await taskExecutionService.stop(ID, DAY, NOW, { executionComment: TEXT })).warnings);

    expect(await box.files()).toEqual(before);
  });

  it.each([
    ['a first comment', undefined, TEXT],
    ['another comment', 'before', TEXT],
    ['no comment any more', 'before', ''],
  ])('a dry run of review warns too, writes nothing and leaves nothing to do by hand: %s', async (_name, comment, next) => {
    await box.start(ID, START);
    await box.stop(ID, NOW, DAY, { comment });
    await breakNote('no other note');
    const before = await box.files();
    const { commentService } = await createServices(box.vault, new WritePlan(true));

    warnsOfThePlan((await commentService.review(ID, DAY, { executionComment: next }, NOW)).warnings);

    expect(await box.files()).toEqual(before);
  });

  // The first stop logs the run and then fails to drop the timer, for the file of the timers keeps changing.
  describe('stop --comment run again after a conflict', () => {
    const EARLIER = '前の回';
    const copies = async (text = TEXT) => (await box.readText(PROJECT)).split('\n').filter(line => line.trim() === `- ✓ ${text}`);
    const stop = () => box.stop(ID, NOW, DAY, { comment: TEXT }, id);

    async function interrupted(): Promise<void> {
      const write = VaultService.prototype.writeFileIfUnchanged;
      let conflicts = 0;
      const spy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockImplementation(function (
        this: VaultService, path: string, content: string, expected: VaultFileSnapshot | null,
      ) {
        if (path === TIMERS) {
          appendFileSync(box.path(TIMERS), ' ');
          conflicts++;
        }
        return write.call(this, path, content, expected);
      });
      const run = await stop();
      spy.mockRestore();
      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'conflict' } });
      expect(conflicts).toBe(TRIES);
    }

    /** What each note is at the first stop and at the second, and the copies of the text after each. */
    it.each<[string, { first: string; second: string; beside?: Beside; copied: [number, number]; warns: boolean }]>([
      ['broken both times', { first: QUOTE, second: QUOTE, copied: [0, 0], warns: true }],
      ['put right in between', { first: QUOTE, second: GOOD, copied: [0, 1], warns: false }],
      ['broken in between', { first: GOOD, second: QUOTE, copied: [1, 1], warns: true }],
      ['broken beside a note with a project', { first: QUOTE, second: QUOTE, beside: 'a note with a project', copied: [0, 0], warns: true }],
      ['good both times', { first: GOOD, second: GOOD, copied: [1, 1], warns: false }],
    ])('logs the run once and copies its text at most once: %s', async (_name, { first, second, beside, copied, warns }) => {
      await box.start(ID, at(DAY, '08:00:00'));
      await box.stop(ID, at(DAY, '08:30:00'), DAY, { comment: EARLIER });
      appendFileSync(box.path(PROJECT), `before\n${TEXT}\nafter\n`);
      id = (await box.duplicate(ID, START)).body.instanceId as string;
      expect((await box.start(ID, START, DAY, id)).body).toMatchObject({ success: true, instanceId: id });
      await breakNote(beside ?? 'no other note', first);

      await interrupted();

      expect((await timers()).map(timer => timer.instanceId)).toEqual([id]);
      expect(await copies()).toHaveLength(copied[0]);
      const other = (await box.start('tc-task-daily-001', NOW)).body.instanceId as string;
      await box.write(NOTE, second);

      const { exitCode, body } = await stop();

      expect({ exitCode, success: body.success }).toEqual({ exitCode: undefined, success: true });
      expect(body.warnings).toEqual(warns ? warned(RUN_SAVED) : undefined);
      expect(await copies()).toHaveLength(copied[1]);
      expect((await timers()).map(timer => timer.instanceId)).toEqual([other]);
      const logged = await runs();
      expect(logged).toHaveLength(2);
      expect(logged).toEqual(expect.arrayContaining([
        expect.objectContaining({ taskId: ID, executionComment: EARLIER }),
        expect.objectContaining({ taskId: ID, instanceId: id, executionComment: TEXT }),
      ]));
      expect(await copies(EARLIER)).toHaveLength(1);
      expect(await box.readText(PROJECT)).toContain(`before\n${TEXT}\nafter\n`);
      expect(await box.readText(NOTE)).toBe(second);
    });
  });
});
