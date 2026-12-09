const asRoot = process.getuid?.() === 0;

/**
 * `it` for a test that makes a file read-only (0o444) and expects tco's write to
 * fail. Skipped as root, which writes it anyway. Runs on Windows, where chmod
 * sets the file's read-only attribute (the real write fails with EPERM there).
 */
export const itUnlessRoot: jest.It = asRoot ? it.skip : it;

/**
 * `it` for a test that needs POSIX permissions: a folder chmod-ed so tco cannot
 * write to or list it, a file chmod-ed so tco cannot read it, or mode bits kept
 * across a write. Skipped as root, which ignores the mode bits, and on Windows,
 * where chmod only sets or clears a file's read-only attribute: a folder stays
 * writable and listable, a file stays readable, and no other mode bit is kept.
 */
export const itWithPosixPermissions: jest.It = asRoot || process.platform === 'win32' ? it.skip : it;
