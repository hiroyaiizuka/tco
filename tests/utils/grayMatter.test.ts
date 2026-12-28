import matter from 'gray-matter';
import { FrontmatterService } from '../../src/services/FrontmatterService';
import { setFrontmatterKeys } from '../../src/utils/noteText';

const BOM = String.fromCharCode(0xfeff);
const block = (first: string, eol = '\n'): string => [first, '{ title: z }', '---', '本文', ''].join(eol);

/** Notes whose first line is `---` with a tag after it. */
const TAGGED: Array<[string, string]> = [
  ['---js', block('---js')],
  ['--- js', block('--- js')],
  ['---js and a space', block('---js ')],
  ['---JS', block('---JS')],
  ['---javascript', block('---javascript')],
  ['---js after a BOM', BOM + block('---js')],
  ['---js with CRLF', block('---js', '\r\n')],
  ['---js after a BOM with CRLF', BOM + block('---js', '\r\n')],
  ['--- and a CR, then js', block('---\rjs')],
  ['---js with CR alone', block('---js', '\r')],
  ['---js with no closing line', '---js\n{ title: z }\n'],
  ['one line, ---js', '---js'],
  ['one line, ---jsz', '---jsz'],
  ['---yaml', '---yaml\ntitle: a\n---\n本文\n'],
  ['---json', '---json\n{ "title": "a" }\n---\n本文\n'],
  ['---coffee', block('---coffee')],
  ['---someday', block('---someday')],
  ['---constructor', block('---constructor')],
  ['---toString', block('---toString')],
  ['---__proto__', block('---__proto__')],
  ['--- -', block('--- -')],
  ['--- and a full-width space', '---\u3000\ntitle: a\n---\n本文\n'],
  ['--- and a no-break space', '---\u00a0\ntitle: a\n---\n本文\n'],
];

describe('a note whose first line has a tag after ---', () => {
  const service = new FrontmatterService({} as never);
  let reads = 0;

  beforeEach(() => {
    reads = 0;
    Object.defineProperty(globalThis, 'z', { configurable: true, get: () => `z${++reads}` });
  });
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).z;
  });

  it.each(TAGGED)('is read as one without frontmatter: %s', (_name, raw) => {
    const text = raw.replace(BOM, '');

    expect(service.parseString(raw)).toEqual({ data: {}, content: text });
    expect(service.parseString(raw)).toEqual({ data: {}, content: text });
    expect(service.noteFromText(raw)).toEqual({ frontmatter: {}, body: `${text.replace(/\r\n/g, '\n').replace(/\n+$/, '')}\n` });
    expect(reads).toBe(0);
  });

  it.each(TAGGED)('keeps all its text under the frontmatter a write adds: %s', (_name, raw) => {
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const bom = raw.startsWith(BOM) ? BOM : '';
    const text = raw.slice(bom.length);

    const written = setFrontmatterKeys(raw, [['status', 'done']]);

    expect(written).toBe(`${bom}---${eol}status: done${eol}---${eol}${text}`);
    expect(service.parseString(written)).toEqual({ data: { status: 'done' }, content: text });
    expect(reads).toBe(0);
  });

  it.each(['js', 'JS', 'javascript', 'json', 'coffee'])('gray-matter itself takes no %s block', language => {
    expect(() => matter(block(`---${language}`), {})).toThrow(`gray-matter engine "${language}" is not registered`);
    expect(reads).toBe(0);
  });
});

describe('a note whose first line is --- alone', () => {
  const service = new FrontmatterService({} as never);

  it.each([
    ['---', '---\ntitle: a\n---\n本文\n'],
    ['--- and white space', '--- \t\ntitle: a\n---\n本文\n'],
    ['a BOM', `${BOM}---\ntitle: a\n---\n本文\n`],
    ['CRLF', '---\r\ntitle: a\r\n---\r\n本文\n'],
  ])('is read with its frontmatter: %s', (_name, raw) => {
    expect(service.parseString(raw)).toEqual({ data: { title: 'a' }, content: '本文\n' });
    expect(service.noteFromText(raw)).toEqual({ frontmatter: { title: 'a' }, body: '本文\n' });
  });

  it('is told from ----, which opens none', () => {
    expect(service.parseString('----\ntitle: a\n---\n')).toEqual({ data: {}, content: '----\ntitle: a\n---\n' });
  });
});

// LEV-780: called without options, gray-matter keeps a note it failed to parse, and the next time gives it out as one
// without frontmatter.
describe('a note whose frontmatter is not YAML', () => {
  it.each([
    ['a quote left open', '---\ntitle: "cut\nproject: "[[P]]"\n---\n本文\n'],
    ['a colon in the title', '---\ntitle: a: b\n---\n本文\n'],
  ])('fails each time it is read, by whichever service: %s', (_name, raw) => {
    const fails = expect.objectContaining({ name: 'YAMLException' }) as Error;

    for (let times = 0; times < 3; times++) {
      const service = new FrontmatterService({} as never);
      expect(() => service.parseString(raw)).toThrow(fails);
      expect(() => service.noteFromText(raw)).toThrow(fails);
    }
  });
});
