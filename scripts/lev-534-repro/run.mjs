// LEV-534 の再現。予定日の無いノートを tco が書き直した前と後の「出る日」と作成日を、表にして残す。
// 見込みとの違いでは落とさない。落とすのは、実験そのものが成り立っていない時（作成日を作れない、対照が動いた、
// tco が失敗した、途中で日付が変わった）だけ。
// 使い方：npm run build の後に node scripts/lev-534-repro/run.mjs <結果を置くフォルダ>
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { release, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const OUT = resolve(process.argv[2] ?? 'artifacts/lev-534');
const CLI = resolve('dist/tco.js');
const FIXTURE = resolve('tests/fixtures/vault');
const TZ = 'Asia/Tokyo';
const DAY_MS = 24 * 60 * 60 * 1000;
const TASKS = 'TaskChute/Task';

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const dayOf = millis => dayFormat.format(new Date(millis));

const startedAt = Date.now();
const DAYS = { 昨日: dayOf(startedAt - DAY_MS), 今日: dayOf(startedAt), 明日: dayOf(startedAt + DAY_MS) };
const dayName = day => Object.keys(DAYS).find(name => DAYS[name] === day) ?? day;
const madeAt = millis => `${dayName(dayOf(millis))} ${timeFormat.format(new Date(millis))}`;

const root = mkdtempSync(join(tmpdir(), 'tco-lev-534-'));
const home = join(root, 'home');
mkdirSync(home);

/** tco が受け取る環境はこれだけ。HOME も Vault も一時フォルダの中を指す（e2e/tco.ts と同じ）。 */
const envFor = vault => ({
  PATH: process.env.PATH ?? '',
  HOME: home,
  USERPROFILE: home,
  TCO_VAULT_PATH: vault,
  TCO_DISABLE_LIVE_URI: '1',
  TZ,
});

const childHome = execFileSync(process.execPath, ['-p', 'require("node:os").homedir()'], { env: envFor(root), encoding: 'utf8' }).trim();
assert.equal(childHome, home, 'tco のホームが一時フォルダを指していない');

function tco(vault, args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args, '--json', '--vault', vault], {
    cwd: home, encoding: 'utf8', env: envFor(vault),
  });
  assert.equal(status, 0, `tco ${args.join(' ')} が失敗した\n${stdout}\n${stderr}`);
  return JSON.parse(stdout);
}

/** ファイルを `millis` に作られた物にする。動かすのはディスクの本物の作成時刻で、tco に見せる値は差し替えない。 */
const AGE = {
  darwin: {
    how: '`utimes` で更新時刻を前の日にして作成時刻を動かし、更新時刻だけを戻す（APFS の性質）',
    age(paths, millis) {
      for (const path of paths) {
        const { atimeMs, mtimeMs } = statSync(path);
        utimesSync(path, atimeMs / 1000, millis / 1000);
        utimesSync(path, atimeMs / 1000, mtimeMs / 1000);
      }
    },
  },
  win32: {
    how: 'PowerShell で `CreationTimeUtc` を前の日にする',
    age(paths, millis) {
      const script = 'foreach ($path in ($env:PATHS | ConvertFrom-Json)) { ' +
        '[IO.File]::SetCreationTimeUtc($path, [DateTimeOffset]::FromUnixTimeMilliseconds([long]$env:MILLIS).UtcDateTime) }';
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        env: { ...process.env, PATHS: JSON.stringify(paths), MILLIS: String(millis) },
      });
    },
  },
  linux: {
    how: '機械の時計を前の日に戻し、その間にファイルを作り直してから、時計を戻す（作成時刻を後から変える方法が無いため）',
    age(paths, millis) {
      assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted', '時計を動かすのは GitHub の使い捨ての機械だけ');
      const setClock = to => execFileSync('sudo', ['-n', 'date', '-s', `@${(to / 1000).toFixed(3)}`]);
      const clock = Date.now();
      const steady = process.hrtime.bigint();
      const realNow = () => clock + Number(process.hrtime.bigint() - steady) / 1e6;
      setClock(millis);
      try {
        for (const path of paths) {
          copyFileSync(path, `${path}.aged`);
          renameSync(`${path}.aged`, path);
        }
      } finally {
        setClock(realNow());
      }
      assert.ok(Math.abs(Date.now() - realNow()) < 2000, '時計が戻っていない');
    },
  },
}[process.platform];

const note = (id, keys = []) => ['---', ...keys, `taskId: ${id}`, 'tags:', '  - task', '---', '', `# ${id}`, ''].join('\n');
const inPlace = (path, change) => writeFileSync(path, change(readFileSync(path, 'utf8')));
const withoutDay = text => text.replace(/^target_date: .*\r?\n/mu, '');

/**
 * プラグインの src/features/goal/taskDate.ts の applyTaskDate で `kind: 'none'`（☀ で今日から外す、編集で「日付なし」）を
 * 選んだ時と同じ。書き込み（processFrontMatter）は今あるファイルへ書くので、作成時刻は動かない。
 */
const takeOffToday = path => inPlace(path, text => {
  const madeToday = dayOf(statSync(path).birthtimeMs) === DAYS.今日;
  const bare = withoutDay(text);
  return madeToday ? bare.replace('---\n', `---\ntarget_date: ${DAYS.明日}\n`) : bare;
});
const takeOffDone = path => {
  takeOffToday(path);
  inPlace(path, text => text.replace('\n---\n', '\nstatus: done\n---\n'));
};

const AI = ['ai_task: true', 'ai_task_host: claude'];
const LINKED = [...AI, 'obsidian_sync:', '  enabled: true', '  taskTitle: 会議', '  matchType: exact'];
const ON_TODAY = [`target_date: ${DAYS.今日}`];
const title = id => ['edit', id, '--title', '別の名前'];
const remind = id => ['remind', id, '--time', '09:30'];

/**
 * `made`：ノートを作った日。`keys`：作った時の frontmatter。`set`：作った後、一覧を見る前に、その場で書く変更。
 * `act`・`run`：一覧を見た後の、tco でない書き込みと、打つ tco。`still`：対照（動いたら実験が成り立っていない）。
 */
const CASES = [
  { group: '対照', what: '何もしない', made: '昨日', still: true },
  { group: '対照', what: '同じファイルへその場で書く（tco ではない）', made: '昨日', still: true, act: path => inPlace(path, text => `${text}追記\n`) },
  { group: '対照', what: '`tco edit --title`、題が今と同じで書かない', made: '昨日', keys: ['title: 同じ題'], still: true, run: id => ['edit', id, '--title', '同じ題'] },
  { group: '対照', what: '予定日が昨日のノートに `tco edit --title`', made: '昨日', keys: [`target_date: ${DAYS.昨日}`], run: title },

  { group: '予定日なし', what: '`tco edit --title`', made: '昨日', run: title },
  { group: '予定日なし', what: '`tco edit --time`', made: '昨日', run: id => ['edit', id, '--time', '10:30'] },
  { group: '予定日なし', what: '`tco edit --body`', made: '昨日', run: id => ['edit', id, '--body', '本文'] },
  { group: '予定日なし', what: '`tco edit --estimate`', made: '昨日', run: id => ['edit', id, '--estimate', '30'] },
  { group: '予定日なし', what: '`tco remind --time`', made: '昨日', run: remind },
  { group: '予定日なし', what: '`tco remind --clear`', made: '昨日', keys: ["reminder_time: '09:30'"], run: id => ['remind', id, '--clear'] },
  { group: '予定日なし', what: '`tco ai link`', made: '昨日', keys: AI, run: id => ['ai', 'link', id, '--to', '会議'] },
  { group: '予定日なし', what: '`tco ai unlink`', made: '昨日', keys: LINKED, run: id => ['ai', 'unlink', id] },

  { group: 'ゴールの画面', what: '「今日から外す」→ 何もしない', made: '昨日', keys: ON_TODAY, set: takeOffToday, still: true },
  { group: 'ゴールの画面', what: '「今日から外す」→ `tco edit --title`', made: '昨日', keys: ON_TODAY, set: takeOffToday, run: title },
  { group: 'ゴールの画面', what: '「今日から外す」→ `tco remind --time`', made: '昨日', keys: ON_TODAY, set: takeOffToday, run: remind },
  { group: 'ゴールの画面', what: '「編集」で日付なしと完了 → `tco edit --title`', made: '昨日', keys: ON_TODAY, set: takeOffDone, run: title },
  { group: 'ゴールの画面', what: '「今日から外す」→ 何もしない', made: '今日', keys: ON_TODAY, set: takeOffToday, still: true },
  { group: 'ゴールの画面', what: '「今日から外す」→ `tco edit --title`', made: '今日', keys: ON_TODAY, set: takeOffToday, run: title },
  { group: 'ゴールの画面', what: '「今日から外す」→ `tco remind --time`', made: '今日', keys: ON_TODAY, set: takeOffToday, run: remind },
];

function newVault(name) {
  const vault = join(root, name);
  cpSync(FIXTURE, vault, { recursive: true });
  return vault;
}

const listDays = (vault, names) => names.map(name => ({ name, tasks: tco(vault, ['list', DAYS[name]]).tasks }));

function look(lists, { path, id }) {
  const { birthtimeMs } = statSync(path);
  const { ino } = statSync(path, { bigint: true });
  const target = readFileSync(path, 'utf8').match(/^target_date: ['"]?([\d-]+)/mu)?.[1];
  const days = lists.flatMap(({ name, tasks }) => tasks.filter(task => task.taskId === id).map(() => name));
  return { days, birthtimeMs, ino, target: target ? dayName(target) : 'なし' };
}

const MARKER = ['会議', '--source', 'gcal', '--source-id', 'g-demo'];
const addOn = name => ['add', ...MARKER, '--date', DAYS[name]];

/** 昨日の分として取り込んだタスク。 */
function importedYesterday(name) {
  const vault = newVault(name);
  const { taskId, filePath } = tco(vault, addOn('昨日'));
  return { vault, taskId, path: join(vault, ...filePath.split('/')) };
}

/** 昨日の分から予定日を消し、`runs` を順に打つ。1 つごとに、同じ目印のタスクを昨日と今日の一覧で数える。 */
function countMarked(scene, { vault, path }, runs) {
  inPlace(path, withoutDay);
  return [['昨日の分から予定日を消した所'], ...runs].map(([what, args]) => {
    const added = args && tco(vault, args);
    const [yesterday, today] = listDays(vault, ['昨日', '今日']).map(({ tasks }) => tasks.filter(task => task.externalId === 'g-demo').length);
    return { scene, what, yesterday, today, alreadyExists: added?.alreadyExists };
  });
}

function measure() {
  const vault = newVault('cases');
  writeFileSync(join(vault, TASKS, '会議.md'), note('tc-task-lev534-human', ON_TODAY));
  const rows = CASES.map((it, index) => {
    const id = `tc-task-lev534-${String(index).padStart(2, '0')}`;
    const path = join(vault, TASKS, `${id}.md`);
    writeFileSync(path, note(id, it.keys));
    return { ...it, id, path };
  });
  const both = importedYesterday('marker-both');
  const only = importedYesterday('marker-only');

  const wanted = startedAt - DAY_MS;
  const old = [...rows.filter(row => row.made === '昨日'), both, only].map(({ path }) => path);
  AGE.age(old, wanted);
  for (const path of old) {
    const off = Math.abs(statSync(path).birthtimeMs - wanted);
    assert.ok(off < 60_000, `${basename(path)} の作成時刻が狙いから ${off} ミリ秒ずれた`);
  }

  for (const row of rows) row.set?.(row.path);
  const allDays = Object.keys(DAYS);
  const listsBefore = listDays(vault, allDays);
  for (const row of rows) {
    row.before = look(listsBefore, row);
    assert.equal(dayName(dayOf(row.before.birthtimeMs)), row.made, `${row.what}：作成日が狙いと違う`);
  }
  for (const row of rows) {
    row.act?.(row.path);
    if (row.run) tco(vault, row.run(row.id));
  }
  const listsAfter = listDays(vault, allDays);
  for (const row of rows) {
    row.after = look(listsAfter, row);
    if (row.still) assert.deepEqual(row.after, row.before, `対照が動いた：${row.what}`);
  }

  const rewrite = ({ taskId }) => ['昨日の分に `tco edit --estimate`', ['edit', taskId, '--estimate', '30']];
  const importToday = ['今日の分を取り込む `tco add --date 今日`', addOn('今日')];
  const steps = [
    ...countMarked('今日の分も取り込み済み', both, [importToday, rewrite(both), ['昨日の分を取り込み直す `tco add --date 昨日`', addOn('昨日')]]),
    ...countMarked('今日の分はまだ無い', only, [rewrite(only), importToday]),
  ];

  assert.equal(dayOf(Date.now()), DAYS.今日, '途中で日付が変わった。もう一度流す');
  return { rows, steps };
}

function report({ rows, steps }) {
  const shown = days => days.join('・') || 'どの日にも出ない';
  const table = (head, lines) => [head, head.map(() => '--'), ...lines].map(cells => `| ${cells.join(' | ')} |`).join('\n');
  return [
    `## LEV-534 ${process.platform}`,
    `OS ${process.platform} ${release()}、Node ${process.version}、日付は日本時間（昨日 ${DAYS.昨日}、今日 ${DAYS.今日}）。`,
    `前の日に作られたノートの作り方：${AGE.how}。`,
    '### 書き直す前と後',
    table(
      ['組', '操作', '作った日', '予定日', '出る日（前）', '出る日（後）', '作成時刻（前）', '作成時刻（後）', '別のファイルになったか', '出る日が動いたか'],
      rows.map(({ group, what, made, before, after }) => [
        group, what, made, after.target, shown(before.days), shown(after.days), madeAt(before.birthtimeMs), madeAt(after.birthtimeMs),
        before.ino === after.ino ? 'いいえ' : 'はい', shown(before.days) === shown(after.days) ? 'いいえ' : '**はい**',
      ]),
    ),
    '### 同じ目印のタスクの件数',
    table(
      ['場面', '順に打った物', '昨日の件数', '今日の件数', 'add の `alreadyExists`'],
      steps.map(({ scene, what, yesterday, today, alreadyExists }) => [scene, what, yesterday, today, alreadyExists ?? '-']),
    ),
    '',
  ].join('\n\n');
}

try {
  const text = report(measure());
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${process.platform}.md`), text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  process.stdout.write(text);
} finally {
  rmSync(root, { recursive: true, force: true });
}
