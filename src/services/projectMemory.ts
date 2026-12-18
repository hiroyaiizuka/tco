/**
 * A project's memory (LEV-512): the `MEMORY.md` beside the `AGENTS.md` its `ai_instructions` leads to, found as the
 * plugin's besideNote finds it (roomBeside) and read as the instructions are. Reads only.
 */
import type { VaultService } from './VaultService.js';
import type { LoadedProject, ProjectWarning } from './ProjectService.js';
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
 * The memory of `project` (none for no project), whose `ai_instructions` leads to its `instructionsPath`. An empty
 * `MEMORY.md` is still the memory. Null when the link leads to another note or nowhere, when there is no `MEMORY.md`
 * (also one gone before it is read) or what is there is not a regular file (a FIFO), and when it or its folder
 * leads out of the vault, or it leads nowhere (a symlink); null with a memory-unreadable warning when it cannot be
 * read. A MEMORY.md in a folder that can be listed but not entered is taken as not there (roomBeside's fileExists).
 */
export async function readProjectMemory(
  vault: VaultService, project: Pick<LoadedProject, 'path' | 'instructionsPath'> | null,
): Promise<{ memory: ProjectMemory | null; warnings: ProjectWarning[] }> {
  const none = { memory: null, warnings: [] };
  if (project === null || project.instructionsPath === null) return none;
  const { instructionsPath } = project;
  let path: string | null = null;
  try {
    path = (await roomBeside(vault, instructionsPath)).memory;
    const text = path === null ? null : await vault.readRegularFile(path);
    return text === null || path === null ? none : { memory: { path, body: instructionsText(text) }, warnings: [] };
  } catch (err) {
    // Gone or a folder since it was listed, or a symlink out of the vault by now: as roomBeside leaves those out.
    if (isMissing(err) || nodeErrnoOf(err) === 'EISDIR' || (err instanceof TcoError && err.code === 'invalid_argument')) return none;
    if (nodeErrnoOf(err) === undefined) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    return {
      memory: null,
      warnings: [{
        code: 'memory-unreadable',
        path: project.path,
        message: `${path === null ? `The memory beside "${instructionsPath}"` : `"${path}"`} could not be read: ${reason}`,
      }],
    };
  }
}
