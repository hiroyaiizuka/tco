import { ExecutionSandbox, LOG, at } from './execution-sandbox';

// LEV-584: title:<name> chooses only when one task, of any day, has the name.

const DAY = '2026-03-10';
const NOW = at(DAY, '20:00');
const A = 'tc-task-aaaa-1';
const B = 'tc-task-bbbb-1';
const T = (path: string): string => `TaskChute/Task/${path}`;

describe('title:<name> of tasks that share the name (LEV-584)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ deviceId: 'tc-dev-tco-test' });
  });
  afterEach(() => box.tearDown());

  const put = (path: string, ...fields: string[]): Promise<void> =>
    box.write(T(path), ['---', ...fields, 'tags:', '  - task', '---', '', 'body', ''].join('\n'));
  const on = (date: string): string => `target_date: '${date}'`;
  const same = (id: string, path: string): Record<string, unknown> => ({ taskId: id, title: 'Same', filePath: T(path) });

  /** What a command that only reads and one that deletes the note are refused with: the same, with no file changed. */
  const refusal = async (title = 'Same'): Promise<{ code: unknown; error: string; candidates: unknown }> => {
    const before = await box.files();
    const shown = await box.show(`title:${title}`, NOW);
    expect(await box.delete(`title:${title}`, DAY, true)).toEqual(shown);
    expect(shown.exitCode).toBe(1);
    expect(await box.files()).toEqual(before);
    const { success, code, error, candidates, ...rest } = shown.body;
    expect({ success, rest }).toEqual({ success: false, rest: {} });
    return { code, error: error as string, candidates };
  };

  it.each<[what: string, fields: string[], said: string]>([
    ['of another day', [on('2026-03-21')], 'planned for 2026-03-21'],
    ['of a day long past', [on('2020-01-01')], 'planned for 2020-01-01'],
    ['that is a routine not due on the day', ['isRoutine: true', 'routine_type: weekly', 'routine_interval: 1', 'routine_weekday: 5', 'routine_start: \'2026-01-01\''], 'a routine'],
    ['made on another day with no planned day', ['created: \'2026-03-02\''], 'no planned day'],
  ])('refuses when the other task is one %s, and says so', async (_what, fields, said) => {
    await put('A.md', `taskId: ${A}`, 'title: Same', on(DAY));
    await put('sub/B.md', `taskId: ${B}`, 'title: Same', ...fields);

    const { code, error, candidates } = await refusal();

    expect(code).toBe('ambiguous');
    expect(error).toContain(`"Same" (${A}, ${T('A.md')}, planned for ${DAY})`);
    expect(error).toContain(`"Same" (${B}, ${T('sub/B.md')}, ${said}`);
    expect(error).toMatch(/\. Specify a taskId\.$/);
    expect(candidates).toEqual([same(A, 'A.md'), same(B, 'sub/B.md')]);
  });

  it.each<[what: string, first: [string, string[]], second: [string, string[]]]>([
    ['one file name in two folders', ['aaa/Same.md', []], ['zzz/Same.md', []]],
    ['a file name, and the title of a file with a number', ['Same.md', []], ['Same (1).md', ['title: Same']]],
  ])('refuses %s', async (_what, [firstPath, first], [secondPath, second]) => {
    await put(firstPath, `taskId: ${A}`, on(DAY), ...first);
    await put(secondPath, `taskId: ${B}`, on('2026-03-21'), ...second);

    const { code, candidates } = await refusal();

    expect(code).toBe('ambiguous');
    expect(candidates).toHaveLength(2);
    expect(candidates).toEqual(expect.arrayContaining([same(A, firstPath), same(B, secondPath)]));
  });

  it('takes two notes of one taskId for one task', async () => {
    await put('A.md', `taskId: ${A}`, 'title: Same', on(DAY));
    await put('copy/A.md', `taskId: ${A}`, 'title: Same', on('2026-03-21'));

    expect(await box.show('title:Same', NOW)).toMatchObject({ body: { success: true, taskId: A } });
  });

  it('counts a task without a taskId, though the one candidate left is not then the answer', async () => {
    await put('A.md', `taskId: ${A}`, 'title: Same', on(DAY));
    await put('sub/B.md', 'title: Same', on('2026-03-21'));

    const { code, error, candidates } = await refusal();

    expect(code).toBe('ambiguous');
    expect(candidates).toEqual([same(A, 'A.md')]);
    expect(error).toBe(
      `Multiple tasks match title "Same": "Same" (${A}, ${T('A.md')}, planned for ${DAY}), ` +
      `"Same" (no taskId, ${T('sub/B.md')}, planned for 2026-03-21). ` +
      'A task without a taskId tco can use is not in "candidates", so do not take the one left there without a look at each path above. Specify a taskId.',
    );
  });

  it('counts a task whose taskId tco cannot take', async () => {
    await put('A.md', `taskId: ${A}`, 'title: Same', on(DAY));
    await put('sub/B.md', 'taskId: mine', 'title: Same', on(DAY));

    const { code, error, candidates } = await refusal();

    expect([code, candidates]).toEqual(['ambiguous', [same(A, 'A.md')]]);
    expect(error).toContain(`"Same" (a taskId tco cannot use, ${T('sub/B.md')}, planned for ${DAY})`);
  });

  it('finds nothing, as before, when no task of the name has a taskId', async () => {
    await put('A.md', 'title: Same', on(DAY));
    await put('sub/B.md', 'title: Same', on(DAY));

    expect(await refusal()).toEqual({ code: 'not_found', error: 'Task not found with title: "Same"', candidates: undefined });
  });

  it('does not count a file of the name that is no task', async () => {
    await put('Same.md', `taskId: ${A}`, on(DAY));
    await box.write(T('notes/Same.md'), '# Notes of a meeting\n');

    expect(await box.show('title:Same', NOW)).toMatchObject({ body: { success: true, taskId: A } });
  });

  it('counts a finished task that has no note any more', async () => {
    await put('A.md', `taskId: ${A}`, 'title: Same', on(DAY));
    await box.writeJson(`${LOG}/2026-03-tasks.json`, { taskExecutions: { [DAY]: [{
      taskTitle: 'Same', taskPath: T('gone.md'), taskId: B, instanceId: `${B}::${DAY}`, startTime: '09:00:00', stopTime: '09:30:00', isCompleted: true,
    }] } });

    const { code, error, candidates } = await refusal();

    expect(code).toBe('ambiguous');
    expect(error).toContain(`"Same" (${B}, ${T('gone.md')}, tco finds no note of it)`);
    expect(candidates).toEqual(expect.arrayContaining([same(A, 'A.md'), same(B, 'gone.md')]));
  });

  it('counts a finished task without a note apart from a note with a taskId tco cannot take', async () => {
    await put('sub/B.md', 'taskId: mine', 'title: Same', on(DAY));
    await box.writeJson(`${LOG}/2026-03-tasks.json`, { taskExecutions: { [DAY]: [{
      taskTitle: 'Same', taskPath: T('gone.md'), taskId: A, instanceId: `${A}::${DAY}`, startTime: '09:00:00', stopTime: '09:30:00', isCompleted: true,
    }] } });

    expect(await refusal()).toMatchObject({ code: 'ambiguous', candidates: [same(A, 'gone.md')] });
  });

  it.each<[what: string, date: string]>([
    ['on another day', '2026-03-21'],
    ['on the same day', DAY],
  ])('counts a finished task without a note apart from a note without a taskId %s', async (_what, date) => {
    await put('aaa/A.md', 'title: Same', on(date));
    await box.writeJson(`${LOG}/2026-03-tasks.json`, { taskExecutions: { [DAY]: [{
      taskTitle: 'Same', taskPath: T('zzz/B.md'), taskId: B, instanceId: `${B}::${DAY}`, startTime: '09:00:00', stopTime: '09:30:00', isCompleted: true, executionComment: 'B comment',
    }] } });

    const { code, error, candidates } = await refusal();
    expect([code, candidates]).toEqual(['ambiguous', [same(B, 'zzz/B.md')]]);
    expect(error).toContain(`"Same" (no taskId, ${T('aaa/A.md')}, planned for ${date})`);
    expect((await box.review('title:Same', NOW, { comment: 'WRONG' })).body).toMatchObject({ success: false, code: 'ambiguous' });
    expect((await box.reset('title:Same', NOW)).body).toMatchObject({ success: false, code: 'ambiguous' });
  });

  it('refuses the task an option names, and the task of another day by its taskId is taken', async () => {
    await put('A.md', `taskId: ${A}`, 'title: Same', on(DAY));
    await put('sub/B.md', `taskId: ${B}`, 'title: Same', on('2026-03-21'));

    expect((await box.aiLogs(NOW, { task: 'title:Same' })).body).toMatchObject({ success: false, code: 'ambiguous' });
    expect((await box.show(B, NOW)).body).toMatchObject({ success: true, taskId: B });
  });
});
