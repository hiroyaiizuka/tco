/**
 * A read that a lookup which must see everything (tco add's lookup of a marker) could not make, where a lenient
 * read would take the failure for "nothing there" or the defaults: what tco could not read, by vault path, and how
 * a person fixes it (a sentence that ends the message).
 */
export class UnreadableError extends Error {
  constructor(readonly what: string, readonly fix: string) {
    super(what);
    this.name = 'UnreadableError';
  }
}

/** A path that is not there (or a file in the way of a folder): the one failure a read may take for "nothing there". */
export const isMissing = (err: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');

/** A note that is there and was read, but whose frontmatter is not YAML (js-yaml's error, which gray-matter passes on). */
export const isUnparsed = (err: unknown): boolean => (err as Error | undefined)?.name === 'YAMLException';

/** Stands for the frontmatter of such a note, told by identity: what it holds, a project too, is not known. */
export const UNPARSED: Readonly<Record<string, unknown>> = Object.freeze({});
