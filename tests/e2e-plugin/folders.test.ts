import { type FolderVault, makeFolders } from '../../e2e-plugin/helpers/folders';

// 実機 E2E の準備は、起動直後のプラグインと同じフォルダを作り合う事がある（LEV-722）。
// 代役の vault で、「無い」と見た後にプラグインが先に作った場面を必ず起こす。

const DIR = 'TaskChute/Projects';
const FOLDER = { children: [] };
const FILE = { extension: 'md' };
/** jest の時間切れ（5秒）より長い。待ってしまえば試験が落ちる。 */
const WAIT_FOREVER = 60_000;

/** `createFolder` は、ディスクに何か在れば Obsidian と同じ文で落ちる。`beforeCreate` は、その直前に割り込むプラグイン。 */
function fakeVault(beforeCreate: (vault: { disk: Map<string, 'file' | 'folder'>; listed: Map<string, object> }) => void = () => {}) {
  const disk = new Map<string, 'file' | 'folder'>();
  const listed = new Map<string, object>();
  const createFolder = jest.fn(async (path: string) => {
    beforeCreate({ disk, listed });
    if (disk.has(path)) throw new Error('Folder already exists.');
    disk.set(path, 'folder');
    listed.set(path, FOLDER);
  });
  const vault: FolderVault = {
    getAbstractFileByPath: path => listed.get(path) ?? null,
    createFolder,
    adapter: {
      stat: async path => {
        const type = disk.get(path);
        return type ? { type } : null;
      },
    },
  };
  return { vault, disk, listed, createFolder };
}

test('無いフォルダを順に作り、在るフォルダは作り直さない', async () => {
  const { vault, listed, createFolder } = fakeVault();
  listed.set('TaskChute', FOLDER);
  await makeFolders(['TaskChute', DIR, `${DIR}/Old`], vault);
  expect(createFolder.mock.calls).toEqual([[DIR], [`${DIR}/Old`]]);
});

test('「無い」と見た後にプラグインが先に作っていれば、それを使って次へ進む', async () => {
  const { vault, listed } = fakeVault(({ disk, listed }) => {
    disk.set(DIR, 'folder');
    listed.set(DIR, FOLDER);
  });
  await makeFolders([DIR, 'Archive'], vault);
  expect([...listed.keys()]).toEqual([DIR, 'Archive']);
});

test('ディスクには在って一覧にまだ無い時は、一覧に出てから返す', async () => {
  const { vault, listed } = fakeVault(({ disk, listed }) => {
    disk.set(DIR, 'folder');
    setTimeout(() => listed.set(DIR, FOLDER), 120);
  });
  await makeFolders([DIR], vault);
  expect(listed.has(DIR)).toBe(true);
});

test('一覧に出ないまま上限を過ぎたら、元のエラーで落とす', async () => {
  const { vault } = fakeVault(({ disk }) => disk.set(DIR, 'folder'));
  await expect(makeFolders([DIR], vault, 100)).rejects.toThrow('Folder already exists.');
});

test('同じ名前のファイルが在る時は、一覧を待たずに元のエラーで落とす', async () => {
  const { vault } = fakeVault(({ disk, listed }) => {
    disk.set(DIR, 'file');
    listed.set(DIR, FILE);
  });
  await expect(makeFolders([DIR], vault, WAIT_FOREVER)).rejects.toThrow('Folder already exists.');
});

test('フォルダが無いままのエラーは、一覧を待たずにそのまま落とす', async () => {
  const { vault } = fakeVault(() => {
    throw new Error('EACCES: permission denied');
  });
  await expect(makeFolders([DIR], vault, WAIT_FOREVER)).rejects.toThrow('EACCES: permission denied');
});
