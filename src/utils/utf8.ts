import { hasTaggedOpening } from './grayMatter.js';
import { frontMatterBodyStart } from './obsidianFrontmatter.js';

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** Whether every byte is UTF-8. A U+FFFD written as UTF-8 is; a byte Node reads as U+FFFD is not. */
export function isUtf8(bytes: Uint8Array): boolean {
  try {
    strictUtf8.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Where tco's task reader (gray-matter) ends the frontmatter in `text` (after a BOM): 0 when the text opens none
 * (gray-matter opens one at `---` that is not `----`), after the first `\n---` past the opening, or null when there is
 * none and the frontmatter runs to the end. Also null for a first line such as `---yaml`: it opens none, but
 * readExternalMarker looks for a marker's keys in the whole note.
 */
function grayMatterEnd(text: string): number | null {
  if (!text.startsWith('---') || text.charAt(3) === '-') return 0;
  if (hasTaggedOpening(text)) return null;
  const close = text.indexOf('\n---', 3);
  return close === -1 ? null : close + '\n---'.length;
}

/**
 * Whether a note's bytes are UTF-8 as far as either frontmatter reader (tco's task reader, Obsidian's) reads them:
 * up to the later of the two ends, or to the end of the note when either opens a frontmatter it does not close.
 * The body after both is not looked at, as no marker is read from it. The first line (a BOM and an opening `---`)
 * says whether a frontmatter opens at all, so a byte there that is not UTF-8 is one in what they read.
 */
export function frontmatterIsUtf8(bytes: Buffer): boolean {
  const firstLineEnd = bytes.indexOf(0x0a);
  if (!isUtf8(bytes.subarray(0, firstLineEnd === -1 ? bytes.length : firstLineEnd))) return false;
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  // One character per byte, so the ends are byte offsets; the delimiters are ASCII, which bytes that are not UTF-8 never hide.
  const text = bytes.toString('latin1', start);
  const ends = [grayMatterEnd(text), frontMatterBodyStart(text)];
  const end = ends.every(at => at !== null) ? Math.max(...ends as number[]) : text.length;
  return isUtf8(bytes.subarray(start, start + end));
}
