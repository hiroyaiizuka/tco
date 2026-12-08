import { FOLDER_NAME_PAIRS, decideFolderName, type FolderKind, type FolderState } from '../../src/services/folderNames';

const absent: FolderState = { exists: false, filled: false };
const empty: FolderState = { exists: true, filled: false };
const filled: FolderState = { exists: true, filled: true };

function decide(states: { Task?: FolderState; Tasks?: FolderState }, remembered?: string) {
  return decideFolderName({
    singular: 'Task',
    plural: 'Tasks',
    remembered,
    stateOf: name => states[name as 'Task' | 'Tasks'] ?? absent,
  });
}

describe('decideFolderName (mirrors plugin LEV-458)', () => {
  it('defines singular and plural pairs for all five folder kinds', () => {
    const kinds: FolderKind[] = ['task', 'log', 'review', 'project', 'goal'];
    expect(Object.keys(FOLDER_NAME_PAIRS)).toEqual(kinds);
    expect(FOLDER_NAME_PAIRS).toEqual({
      task: { singular: 'Task', plural: 'Tasks' },
      log: { singular: 'Log', plural: 'Logs' },
      review: { singular: 'Review', plural: 'Reviews' },
      project: { singular: 'Project', plural: 'Projects' },
      goal: { singular: 'Goal', plural: 'Goals' },
    });
  });

  it('neither exists: plural, not remembered until it is made', () => {
    expect(decide({})).toEqual({ name: 'Tasks', remember: false });
  });

  it('only plural exists: plural', () => {
    expect(decide({ Tasks: empty })).toEqual({ name: 'Tasks', remember: true });
    expect(decide({ Tasks: filled })).toEqual({ name: 'Tasks', remember: true });
  });

  it('only singular exists: singular, so nothing moves', () => {
    expect(decide({ Task: empty })).toEqual({ name: 'Task', remember: true });
    expect(decide({ Task: filled })).toEqual({ name: 'Task', remember: true });
  });

  it('both exist and both filled: plural', () => {
    expect(decide({ Task: filled, Tasks: filled })).toEqual({ name: 'Tasks', remember: true });
  });

  it('both exist and both empty: plural', () => {
    expect(decide({ Task: empty, Tasks: empty })).toEqual({ name: 'Tasks', remember: true });
  });

  it('both exist and only plural has files: plural', () => {
    expect(decide({ Task: empty, Tasks: filled })).toEqual({ name: 'Tasks', remember: true });
  });

  it('both exist but only singular has files: singular', () => {
    expect(decide({ Task: filled, Tasks: empty })).toEqual({ name: 'Task', remember: true });
  });

  it('a remembered name stays, even when the other spelling appears', () => {
    expect(decide({ Task: filled, Tasks: filled }, 'Task')).toEqual({ name: 'Task', remember: false });
    expect(decide({ Task: filled, Tasks: filled }, 'Tasks')).toEqual({ name: 'Tasks', remember: false });
  });

  it('a remembered name that is empty gives way to the other one with files', () => {
    expect(decide({ Task: filled, Tasks: empty }, 'Tasks')).toEqual({ name: 'Task', remember: true });
    expect(decide({ Task: empty, Tasks: filled }, 'Task')).toEqual({ name: 'Tasks', remember: true });
  });

  it('a remembered name that is absent gives way to the other one with files', () => {
    expect(decide({ Task: filled }, 'Tasks')).toEqual({ name: 'Task', remember: true });
    expect(decide({ Tasks: filled }, 'Task')).toEqual({ name: 'Tasks', remember: true });
  });

  it('a remembered name that does not exist yet stays when the other is absent or empty', () => {
    expect(decide({}, 'Task')).toEqual({ name: 'Task', remember: false });
    expect(decide({ Tasks: empty }, 'Task')).toEqual({ name: 'Task', remember: false });
    expect(decide({ Task: empty }, 'Tasks')).toEqual({ name: 'Tasks', remember: false });
  });

  it('an unknown remembered value is ignored', () => {
    expect(decide({ Task: empty }, 'Something')).toEqual({ name: 'Task', remember: true });
    expect(decide({}, 'Something')).toEqual({ name: 'Tasks', remember: false });
  });
});
