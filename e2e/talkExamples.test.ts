import { exampleArgs } from './talkExamples';

// The helper the CLI E2E and the plugin E2E use to fill in a Plan A line: it replaces
// only the placeholders, never a vault root or a note path that happens to hold the same text.

describe('exampleArgs (LEV-472 Plan A test helper)', () => {
  it('fills the date only after --date / --due and a slot only as a whole value, keeping --vault and paths as written', () => {
    const line = 'tco --vault \'/tmp/YYYY-MM-DD/<目的>/vault-a\' goal add --parent=\'Goals/YYYY-MM-DD <タスク名>.md\' ' +
      '--purpose=\'<目的>\' --success-line=\'<達成ライン>\' --due YYYY-MM-DD --dry-run --json -- \'<子ゴール名>\'';
    expect(exampleArgs(line)).toEqual([
      '--vault', '/tmp/YYYY-MM-DD/<目的>/vault-a',
      'goal', 'add',
      '--parent=Goals/YYYY-MM-DD <タスク名>.md',
      '--purpose=目的の案',
      '--success-line=達成の線',
      '--due', '2027-01-15',
      '--dry-run', '--json',
      '--', '子ゴール案',
    ]);
  });

  it('keeps a positional path that holds a placeholder, and takes the values given over the defaults', () => {
    const line = 'tco --vault \'/v/YYYY-MM-DD\' add --goal=\'G/<タスク名>.md\' --date YYYY-MM-DD --dry-run --json -- \'<タスク名>\'';
    expect(exampleArgs(line, { '<タスク名>': '-Vタスク', 'YYYY-MM-DD': '2030-02-03' })).toEqual([
      '--vault', '/v/YYYY-MM-DD',
      'add', '--goal=G/<タスク名>.md', '--date', '2030-02-03', '--dry-run', '--json', '--', '-Vタスク',
    ]);
    expect(exampleArgs('tco --vault \'/v\' goal log \'./YYYY-MM-DD/<記録の1行>.md\' --dry-run --json -- \'<記録の1行>\'')).toEqual([
      '--vault', '/v', 'goal', 'log', './YYYY-MM-DD/<記録の1行>.md', '--dry-run', '--json', '--', '記録の案',
    ]);
  });
});
