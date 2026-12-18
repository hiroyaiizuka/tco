/**
 * A project's memory (LEV-512): the `MEMORY.md` beside the `AGENTS.md` its `ai_instructions` leads to, found as the
 * plugin's besideNote finds it (roomBeside) and read as the instructions are. Reads only.
 */
import type { VaultService } from './VaultService.js';
import type { ProjectWarning } from './ProjectService.js';
import { instructionsText } from './projectConfig.js';
import { roomBeside } from './roomFolder.js';
import { isMissing } from '../utils/unreadable.js';
import { nodeErrnoOf, TcoError } from '../utils/tcoError.js';

/** The project's memory and its text: frontmatter off, trimmed, '' when it has none. */
export interface ProjectMemory {
  path: string;
  body: string;
}

/**
 * The memory of the project note `projectPath`, whose `ai_instructions` leads to `instructionsPath`. An empty
 * `MEMORY.md` is still the memory. Null when the link leads to another note or nowhere, when there is no `MEMORY.md`
 * (also one gone before it is read), and when it or its folder leads out of the vault, or it leads nowhere (a
 * symlink); null with a memory-unreadable warning when it or its folder cannot be read.
 */
export async function readProjectMemory(
  vault: VaultService, projectPath: string, instructionsPath: string | null,
): Promise<{ memory: ProjectMemory | null; warnings: ProjectWarning[] }> {
  if (instructionsPath === null) return { memory: null, warnings: [] };
  try {
    const { memory: path } = await roomBeside(vault, instructionsPath);
    return { memory: path === null ? null : { path, body: instructionsText(await vault.readFile(path)) }, warnings: [] };
  } catch (err) {
    // Gone since it was listed, or a symlink out of the vault by now: as roomBeside leaves those out.
    if (isMissing(err) || (err instanceof TcoError && err.code === 'invalid_argument')) return { memory: null, warnings: [] };
    if (nodeErrnoOf(err) === undefined) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    return {
      memory: null,
      warnings: [{ code: 'memory-unreadable', path: projectPath, message: `The memory beside "${instructionsPath}" could not be read: ${reason}` }],
    };
  }
}
