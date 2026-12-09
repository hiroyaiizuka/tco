import {
  buildGoalPathBlock,
  buildProjectInstructionsBlock,
  composeContextPrompt,
  type GoalPathEntryForPrompt,
} from '../../src/services/aiContextPrompt';

// What the plugin writes (AiTaskInitialPrompt.ts and ja.ts goals.pathPrompt at 247a40dd),
// spelled out here rather than imported, so one changed character fails these tests.
const HEADING = '# ゴールの道筋';
const INTRO = 'このタスクは、下のゴールに向けたものです。いちばん上のゴールから、このタスクのゴールまで順に並べています。作業中は常に意識し、詳しく知りたいときはゴールのノートを読んでください。';

const codePoints = (text: string): number => Array.from(text).length;

function entry(name: string, purpose: string, successLine: string, notePath: string): GoalPathEntryForPrompt {
  return { name, purpose, successLine, notePath };
}

describe('buildGoalPathBlock (plugin buildGoalPathBlock, subject task)', () => {
  it('writes the goals top-down with purpose, success line and note, leaving out an empty field\'s line', () => {
    const text = buildGoalPathBlock([
      entry('会社を伸ばす', '売上を倍にする', '', '/v/Goals/Goal - 会社を伸ばす.md'),
      entry('講座ローンチ', '', '12/23 に公開', '/v/Goals/Goal - 講座ローンチ.md'),
      entry('集客する', '  受講者を集める\n\n広告も使う  ', '\n100 人\n', '/v/Goals/Goal - 集客する.md'),
      entry('ひとり', ' ', '', '/v/Goals/ひとり.md'),
    ]);

    expect(text).toBe([
      '# ゴールの道筋',
      '',
      'このタスクは、下のゴールに向けたものです。いちばん上のゴールから、このタスクのゴールまで順に並べています。作業中は常に意識し、詳しく知りたいときはゴールのノートを読んでください。',
      '',
      '## 1. 会社を伸ばす',
      '',
      '目的：売上を倍にする',
      '',
      'ノート：/v/Goals/Goal - 会社を伸ばす.md',
      '',
      '## 2. 講座ローンチ',
      '',
      '達成ライン：12/23 に公開',
      '',
      'ノート：/v/Goals/Goal - 講座ローンチ.md',
      '',
      '## 3. 集客する',
      '',
      '目的：受講者を集める\n\n広告も使う',
      '',
      '達成ライン：100 人',
      '',
      'ノート：/v/Goals/Goal - 集客する.md',
      '',
      '## 4. ひとり',
      '',
      'ノート：/v/Goals/ひとり.md',
    ].join('\n'));
  });

  it('is null without goals', () => {
    expect(buildGoalPathBlock([])).toBeNull();
  });

  it('fills a field into its line as the plugin\'s i18n does, $ patterns in the value included', () => {
    // applyVariables hands the value to String.replace, which reads $& / $$ / $` in it.
    const text = buildGoalPathBlock([entry('G', 'A$&B $$ C', 'x$`y', '/v/$1.md')]);

    expect(text).toBe([
      HEADING, '', INTRO,
      '', '## 1. G',
      '', '目的：A{value}B $ C',
      '', '達成ライン：x達成ライン：y',
      '', 'ノート：/v/$1.md',
    ].join('\n'));
  });

  it('keeps a goal path of exactly 3000 characters (code points, emoji count once) whole', () => {
    const empty = [HEADING, '', INTRO, '', '## 1. N', '', '目的：', '', 'ノート：/v/n.md'].join('\n');
    const purpose = '😀'.repeat(10) + 'あ'.repeat(3000 - codePoints(empty) - 10);

    const text = buildGoalPathBlock([entry('N', purpose, '', '/v/n.md')]);

    expect(text).toBe([HEADING, '', INTRO, '', '## 1. N', '', `目的：${purpose}`, '', 'ノート：/v/n.md'].join('\n'));
    expect(codePoints(text ?? '')).toBe(3000);
  });

  it('counts the progress request toward the 3000 characters, as the plugin does, and leaves it out of the block', () => {
    const progress = '終わったら、最後の報告の終わりに、この作業で「N」の達成ラインにどこまで近づいたかを書いてください。';
    const empty = [HEADING, '', INTRO, '', '## 1. N', '', '目的：', '', 'ノート：/v/n.md', '', progress].join('\n');
    const fits = 'あ'.repeat(3000 - codePoints(empty));
    const over = `${fits}あ`;
    const block = (purpose: string): string => [HEADING, '', INTRO, '', '## 1. N', '', `目的：${purpose}`, '', 'ノート：/v/n.md'].join('\n');

    expect(buildGoalPathBlock([entry('N', fits, '', '/v/n.md')], { askForProgress: true })).toBe(block(fits));
    expect(buildGoalPathBlock([entry('N', over, '', '/v/n.md')], { askForProgress: true })).toBe(block(`${'あ'.repeat(160)}…`));
    expect(buildGoalPathBlock([entry('N', over, '', '/v/n.md')], { askForProgress: false })).toBe(block(over));
  });

  it('shortens the purpose to 160 characters and … once the goal path is 3001 characters', () => {
    const empty = [HEADING, '', INTRO, '', '## 1. N', '', '目的：', '', 'ノート：/v/n.md'].join('\n');
    const purpose = '😀'.repeat(10) + 'あ'.repeat(3001 - codePoints(empty) - 10);

    const text = buildGoalPathBlock([entry('N', purpose, '', '/v/n.md')]);

    expect(text).toBe([
      HEADING, '', INTRO, '', '## 1. N', '', `目的：${'😀'.repeat(10)}${'あ'.repeat(150)}…`, '', 'ノート：/v/n.md',
    ].join('\n'));
  });

  it('leaves a 160-character field as it is and cuts a 161-character one, from the top goal down until it fits', () => {
    const text = buildGoalPathBlock([
      entry('A', '😀'.repeat(160), '😀'.repeat(161), '/v/a.md'),
      entry('B', 'い'.repeat(2600), '', '/v/b.md'),
    ]);

    expect(text).toBe([
      HEADING, '', INTRO,
      '', '## 1. A',
      '', `目的：${'😀'.repeat(160)}`,
      '', `達成ライン：${'😀'.repeat(160)}…`,
      '', 'ノート：/v/a.md',
      '', '## 2. B',
      '', `目的：${'い'.repeat(160)}…`,
      '', 'ノート：/v/b.md',
    ].join('\n'));
  });

  it('shortens the top goal first and stops once the path fits (two purposes of 2000 characters)', () => {
    const text = buildGoalPathBlock([
      entry('上', 'う'.repeat(2000), '上の達成ライン', '/v/top.md'),
      entry('下', 'え'.repeat(2000), '下の達成ライン', '/v/own.md'),
    ]);

    expect(text).toBe([
      HEADING, '', INTRO,
      '', '## 1. 上',
      '', `目的：${'う'.repeat(160)}…`,
      '', '達成ライン：上の達成ライン',
      '', 'ノート：/v/top.md',
      '', '## 2. 下',
      '', `目的：${'え'.repeat(2000)}`,
      '', '達成ライン：下の達成ライン',
      '', 'ノート：/v/own.md',
    ].join('\n'));
  });

  it('shortens every goal before it drops any field, then drops them from the top down', () => {
    // The names alone take 2550 characters: shortened purposes still do not fit, so the top two lose theirs.
    const text = buildGoalPathBlock([
      entry('X'.repeat(850), 'お'.repeat(300), '', '/v/x.md'),
      entry('Y'.repeat(850), 'か'.repeat(300), '', '/v/y.md'),
      entry('Z'.repeat(850), 'き'.repeat(300), '', '/v/z.md'),
    ]);

    expect(text).toBe([
      HEADING, '', INTRO,
      '', `## 1. ${'X'.repeat(850)}`,
      '', 'ノート：/v/x.md',
      '', `## 2. ${'Y'.repeat(850)}`,
      '', 'ノート：/v/y.md',
      '', `## 3. ${'Z'.repeat(850)}`,
      '', `目的：${'き'.repeat(160)}…`,
      '', 'ノート：/v/z.md',
    ].join('\n'));
  });
});

describe('buildProjectInstructionsBlock (plugin buildProjectInstructionsBlock)', () => {
  it('puts the project name and the trimmed instructions under the English heading', () => {
    expect(buildProjectInstructionsBlock({ projectName: '講座サイト', text: '\n  日本語で書く。\n\n# 守ること\n- 先に聞く。 \n', notePath: '/v/AGENTS.md' })).toBe([
      '# Project instructions',
      '',
      'Standing instructions for the project "講座サイト". Follow them throughout this task.',
      '',
      '日本語で書く。\n\n# 守ること\n- 先に聞く。',
    ].join('\n'));
  });

  it('is null for instructions that are only white space', () => {
    expect(buildProjectInstructionsBlock({ projectName: 'P', text: ' \n\t\n', notePath: '/v/AGENTS.md' })).toBeNull();
  });

  it('keeps instructions of exactly 4000 characters (code points) whole', () => {
    const text = '😀'.repeat(2000) + 'あ'.repeat(2000);

    expect(buildProjectInstructionsBlock({ projectName: 'P', text, notePath: '/v/AGENTS.md' })).toBe([
      '# Project instructions',
      '',
      'Standing instructions for the project "P". Follow them throughout this task.',
      '',
      text,
    ].join('\n'));
  });

  it('cuts instructions of 4001 characters at 4000 and names the note to read the rest from', () => {
    expect(buildProjectInstructionsBlock({ projectName: 'P', text: '😀'.repeat(4001), notePath: '/v/TaskChute/AI/Projects/P/AGENTS.md' })).toBe([
      '# Project instructions',
      '',
      'Standing instructions for the project "P". Follow them throughout this task.',
      '',
      '😀'.repeat(4000),
      '',
      '[The instructions were cut at 4000 characters. Read the rest in: /v/TaskChute/AI/Projects/P/AGENTS.md]',
    ].join('\n'));
  });
});

describe('composeContextPrompt (the context part of composeAiTaskInitialPromptWithContext)', () => {
  const goals = [entry('講座ローンチ', '受講者を増やす', '', '/v/Goals/Goal - 講座ローンチ.md')];
  const goalText = [HEADING, '', INTRO, '', '## 1. 講座ローンチ', '', '目的：受講者を増やす', '', 'ノート：/v/Goals/Goal - 講座ローンチ.md'].join('\n');
  const instructions = { projectName: 'Launch', text: '日本語で答える。', notePath: '/v/AGENTS.md' };
  const instructionsText = [
    '# Project instructions',
    '',
    'Standing instructions for the project "Launch". Follow them throughout this task.',
    '',
    '日本語で答える。',
  ].join('\n');

  it('joins the goal path and the project instructions with a rule', () => {
    expect(composeContextPrompt({ goalPath: goals, askForProgress: true, projectInstructions: instructions })).toBe(`${goalText}\n\n---\n\n${instructionsText}`);
  });

  it('gives the one block there is', () => {
    expect(composeContextPrompt({ goalPath: goals, askForProgress: false, projectInstructions: null })).toBe(goalText);
    expect(composeContextPrompt({ goalPath: [], askForProgress: true, projectInstructions: instructions })).toBe(instructionsText);
  });

  it('is empty without goals and instructions', () => {
    expect(composeContextPrompt({ goalPath: [], askForProgress: true, projectInstructions: null })).toBe('');
    expect(composeContextPrompt({ goalPath: [], askForProgress: true, projectInstructions: { ...instructions, text: '  ' } })).toBe('');
  });
});
