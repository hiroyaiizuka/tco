/** A device id of the form tco issues, and another. */
export const ISSUED_ID = 'tc-dev-tco-11111111-2222-4333-8444-555555555555';
export const OTHER_ID = 'tc-dev-tco-99999999-8888-4777-a666-555555555555';

/** What every message that has a person fix ~/.tcorc says of the deviceId to give it, word for word. */
export const WHICH_DEVICE_ID = 'Keep the file\'s deviceId only if it is this computer\'s and not cut short ' +
  '(if whole, a folder under inbox/ in the TaskChute log folder of a vault it wrote to has that very name). ' +
  'Otherwise use this computer\'s tco folder name there: tc-dev-tco-... or one set by hand, not the plugin\'s tc-dev-... ' +
  '(some may be other computers\'). If none, leave deviceId out.';
export const KEEP_TCORC = `It may hold the deviceId of tco's inbox: fix it rather than removing it or running tco init. ${WHICH_DEVICE_ID}`;
export const VAULT_MEANWHILE = 'Until then, --vault or TCO_VAULT_PATH works only for commands that do not use the run log, such as tco add.';

const ITEM = `"deviceId": "${ISSUED_ID}"`;
const utf16be = (text: string): Buffer => Buffer.from(text, 'utf16le').swap16();

type TcorcCase = [name: string, content: string | Buffer];

/** ~/.tcorc files that are not a JSON object, by what `tco init` does with them (LEV-646). */

/** One deviceId as tco writes it, once, and nothing beside it but a vaultPath, a brace at the head, `}`, commas and blanks: carried over. */
export const KEPT: TcorcCase[] = [
  ['a comma missing', `{"vaultPath": "/v" ${ITEM}}`],
  ['a comma too many', `{"vaultPath": "/v", ${ITEM},}`],
  ['cut short after the id', `{"vaultPath": "/v", ${ITEM}`],
  ['no brace at its head', `"vaultPath": "/v", ${ITEM}}`],
  ['the two items the other way round', `{${ITEM} "vaultPath": "/v"}`],
  ['cut short in the vaultPath after the id', `{${ITEM}, "vaultPath": "/v`],
  ['a quote missing in vaultPath, on a line of its own', `{\n  "vaultPath": "/v,\n  ${ITEM}\n}`],
  ['the same with Windows newlines', `{\r\n  "vaultPath": "/v,\r\n  ${ITEM}\r\n}\r\n`],
  ['a vaultPath that itself has the words', `{"vaultPath": "/tc-dev-tco-notes/deviceId" ${ITEM}}`],
  ['no vaultPath', `{${ITEM}`],
  ['a Windows path with bare backslashes', `{"vaultPath": "C:\\Users\\me\\", ${ITEM}}`],
  ['a brace in vaultPath', `{"vaultPath": "/a{b{c" ${ITEM}}`],
  ['a BOM and a comma missing', `\uFEFF{"vaultPath": "/v" ${ITEM}}`],
  ['a path that is not UTF-8', Buffer.concat([Buffer.from('{"vaultPath": "/'), Buffer.from([0x83, 0x65]), Buffer.from(`" ${ITEM}}`)])],
];

/** A deviceId may be named, but not as one whole item of tco's, or beside text tco does not write: nothing is written. */
export const UNCLEAR: TcorcCase[] = [
  ['the id cut short', `{"vaultPath": "/v", "deviceId": "${ISSUED_ID.slice(0, -6)}`],
  ['the id cut short and closed', `{"vaultPath": "/v" "deviceId": "${ISSUED_ID.slice(0, -6)}"}`],
  ['the id whole, its quote not closed', `{"vaultPath": "/v", "deviceId": "${ISSUED_ID}`],
  ['only the key', '{"vaultPath": "/v", "deviceId'],
  ['only an id, with no key', `{"vaultPath": "/v" "${ISSUED_ID}"}`],
  ['more after the id', `{"vaultPath": "/v" "deviceId": "${ISSUED_ID}-2"}`],
  ['more before the id', `{"vaultPath": "/v" "deviceId": "x${ISSUED_ID}"}`],
  ['an id in capitals', `{"vaultPath": "/v" "deviceId": "tc-dev-tco-${'ABCDEF12-2222-4333-8444-555555555555'}"}`],
  ['the id a dry run stands in', '{"vaultPath": "/v" "deviceId": "tc-dev-tco-00000000-0000-0000-0000-000000000000"}'],
  ['an id set by hand', '{"vaultPath": "/v" "deviceId": "my-mac"}'],
  ['the same id twice', `{${ITEM} "vaultPath": "/v" ${ITEM}}`],
  ['two ids', `{${ITEM} "vaultPath": "/v" "deviceId": "${OTHER_ID}"}`],
  ['an id in another object', `{"backup": {${ITEM}}, "vaultPath": "/v"`],
  ['an id in another object, with no brace at the head', `"vaultPath": "/v", "backup": {${ITEM}}}`],
  ['an id in another object, after the outer one is closed', `{"vaultPath": "/v"}, "backup": {${ITEM}}}`],
  ['an id in a second object, with no brace at the head', `"vaultPath": "/v"}, {${ITEM}}`],
  ['an id in an object after the vaultPath, with no brace at the head', `"vaultPath": "/v" {${ITEM}}`],
  ['an id in an object that opens in a vaultPath with no closing quote', `{"vaultPath": "/v, backup: {\n  ${ITEM}}`],
  ['an id in an array that opens in a vaultPath with no closing quote', `{"vaultPath": "/v, old: [\n  ${ITEM}`],
  ['only a vaultPath that has the words', '{"vaultPath": "/tc-dev-tco-notes/deviceId"'],
  ['an id in a second object with no name', `{"vaultPath": "/v"} {${ITEM}}`],
  ['an id in an array', `{"vaultPath": "/v", "old": [${ITEM}]`],
  ['an array around the object', `[{"vaultPath": "/v", ${ITEM}}]`],
  ['an id in a line comment', `{\n  "vaultPath": "/v"\n  // ${ITEM}\n}`],
  ['an id in a block comment', `{\n  "vaultPath": "/v"\n  /* ${ITEM} */\n}`],
  ['an id on one side of a git conflict', `{\n<<<<<<< HEAD\n  "vaultPath": "/v"\n=======\n  "vaultPath": "/w",\n  ${ITEM}\n>>>>>>> other\n}`],
  ['an item tco does not write', `{"vaultPath": "/v", "other": 1 ${ITEM}}`],
  ['two vaultPaths', `{"vaultPath": "/v" "vaultPath": "/w" ${ITEM}}`],
  ['a quote missing in vaultPath, on the line of the id', `{"vaultPath": "/v, ${ITEM}}`],
  ['NULs after the id', `{"vaultPath": "/v", ${ITEM}\0\0\0\0`],
  ['a JSON string that holds the item', JSON.stringify(`{${ITEM}}`)],
  ['an array of the key and the id', JSON.stringify(['deviceId', ISSUED_ID])],
];

/** Text tco cannot read, where finding no deviceId says nothing: nothing is written. */
export const UNSEEN: TcorcCase[] = [
  ['UTF-16 with a BOM', Buffer.from(`\uFEFF{"vaultPath": "/v", ${ITEM}}`, 'utf16le')],
  ['UTF-16 (big-endian) with no BOM', utf16be(`{"vaultPath": "/v", ${ITEM}}`)],
  ['only NULs', Buffer.alloc(80)],
  ['bytes that are not UTF-8', Buffer.from([0xff, 0xfe, 0xfd])],
];

/** Nothing of a deviceId in it: written anew, as before. */
export const NOTHING_LEFT: TcorcCase[] = [
  ['empty', ''],
  ['blank', ' \n'],
  ['only a BOM', '\uFEFF'],
  ['cut short before the id', '{"vaultPath": "/v'],
  ['a JSON array', '[]'],
  ['a JSON string', '"/v"'],
  ['JSON null', 'null'],
];

const FIX = 'Next: fix the cause (a full disk or a missing permission, for example), then ';
/** Ends the error of a tco init that could not write ~/.tcorc. */
export const AGAIN = `${FIX}run the command again.`;
/** Ends that of the first tco stop, review or reset: run again later, it may act on another run. */
export const LOOK_FIRST = `${FIX}do not repeat the command as it is: see what is recorded now with "tco today" and "tco log <date>", and decide from that.`;
/** In that error when the file may not be there. */
export const IF_THERE = 'If it is there, do not remove it: it may hold the deviceId of tco\'s inbox.';

/** What that error has the user put in ~/.tcorc by hand before anything else, when the file may be cut short; undefined when it says no such thing. */
export const toPutBack = (error: string): string | undefined =>
  error.match(/, then, before any other tco command, replace everything in ~\/\.tcorc with (\{.*\}) and save it\. After that, /)?.[1];
/** `next` (AGAIN or LOOK_FIRST) in the error that has the user put `json` back first. */
export const afterPutting = (json: string, next: string): string =>
  next.replace(', then ', `, then, before any other tco command, replace everything in ~/.tcorc with ${json} and save it. After that, `);
