import {
  legacyToAgents,
  replaceBody,
  roomLinkValue,
  roomName,
  withRoomLink,
  type ProjectRoom,
} from '../../src/services/projectRoom';

function roomAt(path: string): ProjectRoom {
  return { path, agents: `${path}/AGENTS.md`, claude: `${path}/CLAUDE.md`, memory: `${path}/MEMORY.md`, sources: `${path}/sources` };
}

describe('the AI room, as the plugin\'s ProjectInstructionsStore makes one', () => {
  it.each([
    ['Project - Launch', 'Project - Launch'],
    ['Project - Release #2 [draft]', 'Project - Release 2 draft'],
    ['a\\b/c:d*e?f"g<h>i|j#k^l[m]n', 'a b c d e f g h i j k l m n'],
    ['  spaced   out  ', 'spaced out'],
    ['#[]', 'Project'],
  ])('names the room for %j as roomName does: %j', (basename, expected) => {
    expect(roomName(basename)).toBe(expected);
  });

  it('links AGENTS.md by its vault path as the disk spells it, without .md in any case', () => {
    expect(roomLinkValue(roomAt('TaskChute/AI/Projects/Project - Launch 1'))).toBe('[[TaskChute/AI/Projects/Project - Launch 1/AGENTS]]');
    expect(roomLinkValue({ ...roomAt('TaskChute/AI/Projects/launch'), agents: 'TaskChute/AI/Projects/launch/agents.MD' }))
      .toBe('[[TaskChute/AI/Projects/launch/agents]]');
  });

  it('links the note to AGENTS.md by its vault path without .md, quoted, after the keys already there', () => {
    const room = roomAt('TaskChute/AI/Projects/Project - Launch');

    expect(withRoomLink('---\nstatus: todo\ngoal: "[[Goal - Ship]]"\n---\nBody\n', room))
      .toBe('---\nstatus: todo\ngoal: "[[Goal - Ship]]"\nai_instructions: "[[TaskChute/AI/Projects/Project - Launch/AGENTS]]"\n---\nBody\n');
  });

  it('replaceBody keeps frontmatter (and leading BOM) and replaces the body as ProjectInstructionsStore.replaceBody does', () => {
    expect(replaceBody('old\n', 'new')).toBe('new\n');
    expect(replaceBody('old\n', '')).toBe('');
    expect(replaceBody('', '')).toBe('');
    expect(replaceBody('---\nowner: me\n---\nold\n', 'new')).toBe('---\nowner: me\n---\n\nnew\n');
    expect(replaceBody('---\nowner: me\n---\n\nold\n', '')).toBe('---\nowner: me\n---\n\n');
    expect(replaceBody('---\r\nowner: me\r\n---\r\nold\r\n', 'new')).toBe('---\r\nowner: me\r\n---\n\nnew\n');
    expect(replaceBody('\uFEFF---\nowner: me\n---\n\nold\n', 'new')).toBe('\uFEFF---\nowner: me\n---\n\nnew\n');
  });

  it('legacyToAgents drops taskchute_kind and project while preserving custom frontmatter and trimming body', () => {
    const plain = [
      '---',
      'taskchute_kind: project-instructions',
      'project: "[[Project - Launch]]"',
      '---',
      '',
      '  Keep it brief.  ',
      '',
    ].join('\n');
    expect(legacyToAgents(plain)).toBe('Keep it brief.\n');

    const withCustom = [
      '\uFEFF---',
      'taskchute_kind: project-instructions',
      'project: "[[Project - Launch]]"',
      '',
      'owner: me',
      'tags:',
      '  - ai',
      '---',
      '',
      'Keep it brief.',
    ].join('\n');
    expect(legacyToAgents(withCustom)).toBe('---\nowner: me\ntags:\n  - ai\n---\n\nKeep it brief.\n');
    expect(replaceBody(legacyToAgents(withCustom), 'Updated.')).toBe('---\nowner: me\ntags:\n  - ai\n---\n\nUpdated.\n');
    expect(replaceBody(legacyToAgents(withCustom), '')).toBe('---\nowner: me\ntags:\n  - ai\n---\n\n');
  });
});
