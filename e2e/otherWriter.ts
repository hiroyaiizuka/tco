/**
 * Loaded into tco before dist/tco.js. Another writer adds OTHER to NOTE, in place as Obsidian does: right after tco's
 * look number CUT at the note (a stat or a read) came back, or, with CUT=temp, right after tco wrote the temp file that
 * is to replace it, or, with CUT=every, after every look, or, with CUT=stdin, when tco turns to its stdin. LOOKS gets a line for each look before that temp
 * file: the ones after it are the last comparison. ACT, when given, is what the other writer does instead. With
 * CUT=list<n> the note is away only while tco lists its folder the nth time.
 */
export const PRELOAD = `
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const { readdir, readFile, stat, writeFile } = fsp;
const { NOTE, CUT, OTHER, LOOKS, ACT } = process.env;
let looks = 0;
let written = false;
const other = () => (ACT ? new Function('fs', 'path', 'NOTE', ACT)(fs, path, NOTE) : fs.appendFileSync(NOTE, OTHER));
if (CUT === 'stdin') {
  const { get } = Object.getOwnPropertyDescriptor(process, 'stdin');
  Object.defineProperty(process, 'stdin', { get() {
    Object.defineProperty(process, 'stdin', { get });
    other();
    return process.stdin;
  }, configurable: true });
}
const looking = real => async (file, ...rest) => {
  const seen = await real(file, ...rest);
  if (path.basename(String(file)) !== path.basename(NOTE) || written) return seen;
  looks += 1;
  fs.appendFileSync(LOOKS, 'look\\n');
  if (CUT === 'every' || String(looks) === CUT) other();
  return seen;
};
let lists = 0;
fsp.readdir = async (folder, ...rest) => {
  if (path.basename(String(folder)) !== path.basename(path.dirname(NOTE)) || 'list' + (lists += 1) !== CUT) return readdir(folder, ...rest);
  fs.renameSync(NOTE, NOTE + '.away');
  try {
    return await readdir(folder, ...rest);
  } finally {
    fs.renameSync(NOTE + '.away', NOTE);
  }
};
fsp.readFile = looking(readFile);
fsp.stat = looking(stat);
fsp.writeFile = async (file, ...rest) => {
  await writeFile(file, ...rest);
  if (!path.basename(String(file)).startsWith('.' + path.basename(NOTE) + '.tmp-')) return;
  written = true;
  if (CUT === 'temp') other();
};
`;

export const OTHER = '\nwritten by another writer\n';
