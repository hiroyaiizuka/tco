import { pickFreeFolderPath, projectRoom, roomFiles, roomName, withRoomLink } from '../../src/services/projectRoom';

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

  it('numbers a taken room from 2, as pickFreeFolderPath does', () => {
    const taken = new Set(['Root/Launch', 'Root/Launch 2']);

    expect(pickFreeFolderPath('Root', 'Launch', path => taken.has(path))).toBe('Root/Launch 3');
    expect(pickFreeFolderPath('Root', 'Other', path => taken.has(path))).toBe('Root/Other');
    expect(pickFreeFolderPath('', 'Launch', () => false)).toBe('Launch');
  });

  it('lays out the room and starts AGENTS.md and MEMORY.md empty, CLAUDE.md pointing at AGENTS.md', () => {
    const room = projectRoom('TaskChute/AI/Projects', 'Project - Launch 1', () => false);

    expect(room).toEqual({
      path: 'TaskChute/AI/Projects/Project - Launch 1',
      agents: 'TaskChute/AI/Projects/Project - Launch 1/AGENTS.md',
      claude: 'TaskChute/AI/Projects/Project - Launch 1/CLAUDE.md',
      memory: 'TaskChute/AI/Projects/Project - Launch 1/MEMORY.md',
      sources: 'TaskChute/AI/Projects/Project - Launch 1/sources',
    });
    expect(roomFiles(room)).toEqual([[room.agents, ''], [room.claude, '@AGENTS.md\n'], [room.memory, '']]);
  });

  it('links the note to AGENTS.md by its vault path without .md, quoted, after the keys already there', () => {
    const room = projectRoom('TaskChute/AI/Projects', 'Project - Launch', () => false);

    expect(withRoomLink('---\nstatus: todo\ngoal: "[[Goal - Ship]]"\n---\nBody\n', room))
      .toBe('---\nstatus: todo\ngoal: "[[Goal - Ship]]"\nai_instructions: "[[TaskChute/AI/Projects/Project - Launch/AGENTS]]"\n---\nBody\n');
  });
});
