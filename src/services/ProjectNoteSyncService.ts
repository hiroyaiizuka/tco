import type { FrontmatterService } from './FrontmatterService.js';
import type { VaultService } from './VaultService.js';
import { isProjectInstructionsFrontmatter, resolveTaskProjectPath } from './goalConfig.js';
import {
  addRunningLogEntry,
  ensureLogSection,
  findLogSection,
  formatExecutionCommentLines,
  formatRunningCommentLines,
  setExecutionCommentEntry,
  splitLogSection,
  type LogMutationResult,
} from './projectNoteLogMarkdown.js';
import { displayTitle } from '../utils/taskTitle.js';
import { readWikilinkPath } from '../utils/wikilink.js';

/** Heading added when a project note has no log section yet (matches plugin Japanese UI and `tco context --format prompt`). */
export const PROJECT_LOG_HEADING = '## ログ';

export interface ProjectNoteSyncWarning {
  code: 'project-not-found';
  path: string;
  message: string;
}

export interface ProjectNoteSyncResult {
  changed: boolean;
  projectPath: string | null;
  warnings: ProjectNoteSyncWarning[];
}

export interface RunningCommentSyncParams {
  taskPath: string;
  frontmatter: Record<string, unknown> | null | undefined;
  dateKey: string;
  taskTitle: string;
  at: number;
  text: string;
}

export interface ExecutionCommentSyncParams {
  taskPath: string;
  frontmatter: Record<string, unknown> | null | undefined;
  dateKey: string;
  taskTitle: string;
  previousText?: string;
  nextText: string;
}

/**
 * Display title for a task in a project note's log section, mirroring the
 * plugin's `ProjectNoteSyncService.resolveTaskDisplayTitle`:
 * note's displayTitle (`title` trimmed -> note basename) -> logged/running `taskTitle` -> `'Untitled task'`.
 */
export function resolveTaskDisplayTitle(
  task: { frontmatter: Record<string, unknown>; name: string } | null | undefined,
  fallbackTitle?: string,
): string {
  const candidates = [
    task ? displayTitle(task) : undefined,
    fallbackTitle,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return 'Untitled task';
}

function configuredProjectLabel(frontmatter: Record<string, unknown> | null | undefined): string | null {
  if (!frontmatter) return null;
  const explicit = typeof frontmatter.project_path === 'string' ? frontmatter.project_path.trim() : '';
  if (explicit.length > 0) return explicit;
  const rawProject = typeof frontmatter.project === 'string' ? frontmatter.project.trim() : '';
  if (rawProject.length > 0) return readWikilinkPath(rawProject) ?? rawProject;
  return null;
}

function projectNotFoundWarning(taskPath: string, label: string): ProjectNoteSyncWarning {
  return {
    code: 'project-not-found',
    path: taskPath,
    message: `Project note for "${label}" was not found; the comment was not copied to a project note.`,
  };
}

function joinLogSection(before: string, body: string, after: string): string {
  const needsNewline = body.length > 0 && !before.endsWith('\n') && !body.startsWith('\n');
  return `${before}${needsNewline ? '\n' : ''}${body}${after}`;
}

/**
 * Syncs running and post-execution task comments into the linked project note's
 * log section, matching TaskChute plugin's `ProjectNoteSyncService` (v3.1.3 / LEV-462).
 *
 * All reads and writes go through `VaultService` so `--dry-run` and `TCO_READONLY=1`
 * automatically plan or refuse project note updates.
 */
export class ProjectNoteSyncService {
  constructor(
    private readonly vault: VaultService,
    private readonly frontmatterService: FrontmatterService,
  ) {}

  /** Copies a running task comment (`HH:MM ...`) into the linked project note. */
  async syncRunningComment(params: RunningCommentSyncParams): Promise<ProjectNoteSyncResult> {
    const lines = formatRunningCommentLines(params.at, params.text);
    if (lines.length === 0) return { changed: false, projectPath: null, warnings: [] };

    const resolved = await this.resolveProjectNote(params.taskPath, params.frontmatter);
    if (!resolved.projectPath || resolved.content === null) {
      return { changed: false, projectPath: null, warnings: resolved.warnings };
    }

    const next = this.applyLogMutation(resolved.content, true, (body, options) =>
      addRunningLogEntry(body, params.dateKey, params.taskTitle, lines, options),
    );
    if (next === null) return { changed: false, projectPath: resolved.projectPath, warnings: [] };

    await this.vault.writeFile(resolved.projectPath, next);
    return { changed: true, projectPath: resolved.projectPath, warnings: [] };
  }

  /** Copies, updates, or clears a post-execution comment (`✓ ...`) in the linked project note. */
  async syncExecutionComment(params: ExecutionCommentSyncParams): Promise<ProjectNoteSyncResult> {
    const removing = formatExecutionCommentLines(params.nextText).length === 0;
    if (removing && !params.previousText?.trim()) {
      return { changed: false, projectPath: null, warnings: [] };
    }

    const resolved = await this.resolveProjectNote(params.taskPath, params.frontmatter);
    if (!resolved.projectPath || resolved.content === null) {
      return { changed: false, projectPath: null, warnings: resolved.warnings };
    }

    const next = this.applyLogMutation(resolved.content, !removing, (body, options) =>
      setExecutionCommentEntry(body, params.dateKey, params.taskTitle, params.previousText, params.nextText, options),
    );
    if (next === null) return { changed: false, projectPath: resolved.projectPath, warnings: [] };

    await this.vault.writeFile(resolved.projectPath, next);
    return { changed: true, projectPath: resolved.projectPath, warnings: [] };
  }

  private async resolveProjectNote(
    taskPath: string,
    frontmatter: Record<string, unknown> | null | undefined,
  ): Promise<{ projectPath: string | null; content: string | null; warnings: ProjectNoteSyncWarning[] }> {
    const label = configuredProjectLabel(frontmatter);
    if (!label) return { projectPath: null, content: null, warnings: [] };

    const vaultFiles = (await this.vault.listMarkdownFiles('')).sort();
    const projectPath = resolveTaskProjectPath(taskPath, frontmatter, vaultFiles);
    if (!projectPath) {
      return { projectPath: null, content: null, warnings: [projectNotFoundWarning(taskPath, label)] };
    }

    const content = await this.vault.readFile(projectPath);
    let projectFrontmatter: Record<string, unknown> = {};
    try {
      projectFrontmatter = this.frontmatterService.noteFromText(content).frontmatter;
    } catch {
      // Malformed YAML in the project note: keep treating it as a regular note, not an instructions note.
    }
    if (isProjectInstructionsFrontmatter(projectFrontmatter)) {
      return { projectPath: null, content: null, warnings: [projectNotFoundWarning(taskPath, label)] };
    }

    return { projectPath, content, warnings: [] };
  }

  private applyLogMutation(
    content: string,
    createSection: boolean,
    mutate: (body: string, options: { hasAfter: boolean }) => LogMutationResult,
  ): string | null {
    let source = content;
    let position: number;
    if (createSection) {
      const ensured = ensureLogSection(content, PROJECT_LOG_HEADING);
      source = ensured.content;
      position = ensured.position;
    } else {
      const found = findLogSection(content);
      if (!found.exists) return null;
      position = found.position;
    }
    const { before, body, after } = splitLogSection(source, position);
    const result = mutate(body, { hasAfter: after.length > 0 });
    return result.changed ? joinLogSection(before, result.body, after) : null;
  }
}
