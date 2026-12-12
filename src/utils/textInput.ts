import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { nodeErrnoOf, TcoError } from './tcoError.js';

/** Text handed over by a file or stdin larger than this is surely a wrong file or pipe. */
export const MAX_TEXT_INPUT_BYTES = 1024 * 1024;

/** What the text is for, as messages name it: `--body-file` and `body`. */
export interface TextInputOption {
  option: string;
  noun: string;
}

function tooLarge({ noun }: TextInputOption): TcoError {
  return new TcoError('invalid_argument', `The ${noun} is larger than ${MAX_TEXT_INPUT_BYTES} bytes.`);
}

/**
 * The text a `--…-file <path|->` option hands over: stdin for `-`, otherwise
 * a regular file the caller names, the one kind of file besides ~/.tcorc that
 * tco reads outside the vault (AGENTS.md). Only up to MAX_TEXT_INPUT_BYTES.
 */
export async function readTextInput(
  input: TextInputOption,
  path: string,
  readStdin: () => Promise<string>,
): Promise<string> {
  if (path === '-') return readStdin();
  // One handle for the check and the read, opened without blocking on a FIFO.
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!(await handle.stat()).isFile()) throw new TcoError('io_error', 'not a regular file');
  } catch (err) {
    await handle?.close();
    const reason = err instanceof Error ? err.message : String(err);
    const errno = nodeErrnoOf(err);
    const code = errno === 'ENOENT' ? 'not_found' : 'io_error';
    throw new TcoError(code, `Cannot read ${input.option} "${path}": ${reason}`, { cause: err });
  }
  try {
    const buffer = Buffer.allocUnsafe(MAX_TEXT_INPUT_BYTES + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length > MAX_TEXT_INPUT_BYTES) throw tooLarge(input);
    }
    return decodeText(buffer.subarray(0, length), `${input.option} "${path}"`);
  } finally {
    await handle.close();
  }
}

/** Reads all of stdin for `<option> -`; a terminal on stdin is refused rather than waited on. */
export function stdinReader(input: TextInputOption): () => Promise<string> {
  return async () => {
    if (process.stdin.isTTY) throw new TcoError('invalid_argument', `${input.option} - reads the ${input.noun} from stdin; pipe it in.`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      size += buffer.length;
      if (size > MAX_TEXT_INPUT_BYTES) throw tooLarge(input);
      chunks.push(buffer);
    }
    return decodeText(Buffer.concat(chunks), 'stdin');
  };
}

/**
 * UTF-8 only: text in another encoding (Shift_JIS, …) is refused rather than
 * written as U+FFFD. A BOM belongs to the file, not to the text, and is dropped.
 */
function decodeText(bytes: Uint8Array, source: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new TcoError('invalid_argument', `${source} is not UTF-8 text.`);
  }
}
