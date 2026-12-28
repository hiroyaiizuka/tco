/** The only module that calls gray-matter (eslint.config.mjs keeps the rest of src from importing it): frontmatter is YAML only. */
import matter from 'gray-matter';

/** gray-matter's parsers by language name (its typings omit them). With YAML's alone left, it throws on any other language. */
const { engines } = matter as unknown as { engines: Record<string, unknown> };
for (const name of Object.keys(engines)) {
  if (name !== 'yaml') delete engines[name];
}

/**
 * A first line with anything but spaces and tabs (noteText.ts's OPEN_RE) after its `---`: `---yaml`, `--- x` or a
 * full-width space, not `----`. ASCII only, so utf8.ts can test bytes read as latin1.
 */
const TAGGED_OPENING = /^\uFEFF?---(?!-)[ \t\r]*[^ \t\r\n]/;

/** Whether the note's first line is `---` with a tag after it, which opens no frontmatter for Obsidian nor for tco. */
export function hasTaggedOpening(raw: string): boolean {
  return TAGGED_OPENING.test(raw);
}

/**
 * A note split by gray-matter into its YAML frontmatter and its text (without a BOM). One with a tagged opening has no
 * frontmatter. `loadYaml` reads the block in place of gray-matter's own YAML. Always with options: without them
 * gray-matter keeps each result by the note's text, that of a block it failed to parse as an empty one (LEV-780).
 */
export function readGrayMatter(raw: string, loadYaml?: (text: string) => object): { data: unknown; content: string } {
  if (hasTaggedOpening(raw)) return { data: {}, content: raw.replace(/^\uFEFF/, '') };
  return matter(raw, loadYaml ? { engines: { yaml: loadYaml } } : {});
}
