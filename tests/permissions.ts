/**
 * `it` for a test that needs POSIX permissions: a folder chmod-ed so tco cannot
 * write to or list it, a file chmod-ed so tco cannot read it, or mode bits kept
 * across a write. Skipped as root, which ignores the mode bits, and on Windows,
 * where chmod only sets or clears a file's read-only attribute: a folder stays
 * writable and listable, a file stays readable, and no other mode bit is kept.
 * A file made read-only (0o444) does refuse writes on Windows; those tests run there.
 */
export const itWithPosixPermissions: jest.It = process.getuid?.() === 0 || process.platform === 'win32' ? it.skip : it;
