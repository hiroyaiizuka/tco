import yaml from 'js-yaml';

/** js-yaml 3 keeps each type's tag and every schema's compiled type lists, but its typings omit them. */
type TaggedType = yaml.Type & { tag: string };
interface CompiledSchema {
  compiledImplicit: TaggedType[];
  compiledExplicit: TaggedType[];
}

const TIMESTAMP = 'tag:yaml.org,2002:timestamp';
const NUMBERS = new Set(['tag:yaml.org,2002:int', 'tag:yaml.org,2002:float']);

/** The same type, but a plain scalar with ":" in it (YAML 1.1 base 60, e.g. 10:30 → 630) stays a string. */
function withoutBase60(type: TaggedType): yaml.Type {
  return new yaml.Type(type.tag, {
    kind: 'scalar',
    resolve: (data: string) => !data.includes(':') && type.resolve(data),
    construct: type.construct,
    predicate: type.predicate ?? undefined,
    instanceOf: type.instanceOf ?? undefined,
  });
}

let schema: yaml.Schema | undefined;

/**
 * gray-matter's schema (js-yaml's default safe schema) minus the YAML 1.1
 * guesses that change what was written: a plain `2026-02-26` stays a string
 * instead of a Date, and `10:30` stays a string instead of 630. Explicit tags
 * (`!!timestamp`, `!!int`, `!!set`, ...) still load as before.
 *
 * Built on first use: it reads js-yaml 3 internals, so if those ever change
 * the commands that read or write a note's frontmatter fail, not every command at startup.
 */
export function asWrittenSchema(): yaml.Schema {
  if (schema) return schema;
  const base = yaml.DEFAULT_SAFE_SCHEMA as unknown as CompiledSchema;
  schema = new yaml.Schema({
    include: [yaml.FAILSAFE_SCHEMA],
    implicit: base.compiledImplicit
      .filter(type => type.tag !== TIMESTAMP)
      .map(type => (NUMBERS.has(type.tag) ? withoutBase60(type) : type)),
    // Explicit tags look types up by tag, the later list winning: keep the stock int, float and timestamp there.
    explicit: [...base.compiledExplicit, ...base.compiledImplicit.filter(type => type.tag === TIMESTAMP || NUMBERS.has(type.tag))],
  });
  return schema;
}
