import { frontmatterIsUtf8, isUtf8 } from '../../src/utils/utf8';

/** The text as UTF-8, with every "\xff" in it as the byte 0xff, which is not UTF-8. */
const bytesOf = (text: string): Buffer => Buffer.concat(text.split('\xff').flatMap((part, i) =>
  (i === 0 ? [Buffer.from(part, 'utf-8')] : [Buffer.from([0xff]), Buffer.from(part, 'utf-8')])));

describe('isUtf8', () => {
  it('takes U+FFFD written as UTF-8, and no byte that is not UTF-8', () => {
    expect(isUtf8(bytesOf('置換 \uFFFD'))).toBe(true);
    expect(isUtf8(bytesOf('W\xffork'))).toBe(false);
  });
});

describe('frontmatterIsUtf8', () => {
  it.each([
    ['in the body after the frontmatter', '---\nexternal_id: abc\n---\nメモ \xff\n', true],
    ['in the body after a BOM and the frontmatter', '\uFEFF---\nexternal_id: abc\n---\nメモ \xff\n', true],
    ['past the first line of a note that opens no frontmatter', '# メモ\nexternal_id: \xffbc\n', true],
    ['in the first line of a note that opens no frontmatter, which may have been an opening', '# メモ \xff\nexternal_id: abc\n', false],
    ['in the opening ---, in place of its first dash', '﻿\xff--\nexternal_id: abc\n---\n', false],
    ['in the opening ---, in place of its last dash', '--\xff\nexternal_id: abc\n---\n', false],
    ['in the frontmatter', '---\nexternal_id: \xffbc\n---\n', false],
    ['after a closing line Obsidian does not take (--- with a space after it)', '---\nexternal_id: abc\n--- \nメモ \xff\n', false],
    ['after the closing line of a note that starts with ---x', '---x\na: 1\n---\nb: \xff\n', false],
    ['after a closing line only Obsidian takes later on (---x for gray-matter)', '---\na: 1\n---x\nb: \xff\n---\n', false],
    ['anywhere in a frontmatter with no closing line', '---\nexternal_id: abc\nメモ \xff\n', false],
  ])('a byte that is not UTF-8 %s', (_case, text, utf8) => {
    expect(frontmatterIsUtf8(bytesOf(text))).toBe(utf8);
  });

  it('a byte that is not UTF-8 in place of the second byte of a BOM', () => {
    expect(frontmatterIsUtf8(Buffer.concat([Buffer.from([0xef, 0xff, 0xbf]), bytesOf('---\r\nexternal_id: abc\r\n---\r\n')]))).toBe(false);
  });
});
