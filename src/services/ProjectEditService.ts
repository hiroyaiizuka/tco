/**
 * tco project edit: edits a project note's status, goal and AI instructions.
 * Frontmatter is edited line by line (utils/noteText.ts), leaving every other
 * line and the body untouched byte for byte. AI instructions follow the plugin's
 * ProjectInstructionsStore (replaceBody on an existing room, migration of an old
 * `taskchute_kind: project-instructions` note into a new room, or creating a new
 * room when instructions are non-empty). Everything is planned before writing,
 * and partial writes are rolled back on failure.
 */
import { isDeepStrictEqual } from 'node:util';
import type { VaultService } from './VaultService.js';
import { classifyError, TcoError } from '../utils/tcoError.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { ProjectService } from './ProjectService.js';
import type { ProjectStatus } from './ProjectCreateService.js';
import { GOAL_LINK_KEY, isProjectInstructionsFrontmatter } from './goalConfig.js';
import { PROJECT_INSTRUCTIONS_LINK_KEY, readProjectInstructionsLink } from './projectConfig.js';
import {
  legacyToAgents,
  projectRoom,
  replaceBody,
  roomFiles,
  roomLinkValue,
  type ProjectRoom,
} from './projectRoom.js';
import { ownGoalUpdates, type FrontmatterUpdate, type TaskGoalChoice } from './taskGoal.js';
import { toYamlQuoted } from '../utils/aiTaskNote.js';
import { loadFrontmatter, setFrontmatterKeys, splitNote, WrittenAs } from '../utils/noteText.js';
import { resolveLink } from '../utils/wikilink.js';

export type ProjectEditField = 'status' | 'goal' | 'instructions';

export interface ProjectEditRequest {
  status?: ProjectStatus;
  /** The project's goal, as chooseTaskGoal gives it; `{ goal: null }` removes it. */
  goal?: TaskGoalChoice;
  /** Raw text from --instructions or --instructions-file ('' or whitespace clears). */
  instructions?: string;
}

export type InstructionsWriteAction =
  | { kind: 'none' } |
  { kind: 'update-existing'; path: string; current: string; next: string } |
  { kind: 'create-room'; room: ProjectRoom; agentsContent: string } |
  { kind: 'migrate-legacy'; legacyPath: string; room: ProjectRoom; agentsContent: string };

/** Every edit and write decided whole before anything on disk is touched. */
export interface ProjectEditPlan {
  projectPath: string;
  rawProject: string;
  nextProject: string;
  instructionsAction: InstructionsWriteAction;
  changed: boolean;
  changedFields: ProjectEditField[];
  /** Non-null only when this edit creates a new AI room (create-room or migrate-legacy). */
  room: ProjectRoom | null;
}

const FRONTMATTER_OPEN = /^\uFEFF?---[ \t]*\r?\n/;

function readBeforeFrontmatter(raw: string): Record<string, unknown> {
  return FRONTMATTER_OPEN.test(raw) ? loadFrontmatter(splitNote(raw).lines) : {};
}

/**
 * Where `--instructions` lands, from the project's `ai_instructions` link resolved against Markdown notes: a new AI
 * room (no link, or it reaches no note), refused (it reaches a project note: the same file on disk, under any
 * spelling), an old instructions note moved into a new room, or the linked file rewritten in place.
 */
export type InstructionsTarget =
  | { kind: 'new-room' } |
  { kind: 'project-note'; path: string; self: boolean } |
  { kind: 'legacy-note'; path: string; current: string } |
  { kind: 'in-place'; path: string; current: string };

function aiInstructionsUpdate(room: ProjectRoom): FrontmatterUpdate {
  const link = roomLinkValue(room);
  return [
    PROJECT_INSTRUCTIONS_LINK_KEY,
    new WrittenAs(link, [`${PROJECT_INSTRUCTIONS_LINK_KEY}: ${toYamlQuoted(link)}`]),
  ];
}

export class ProjectEditService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly frontmatterService: FrontmatterService,
    private readonly projectService: ProjectService,
  ) {}

  /**
   * Decides all changes for `query` without writing anything. Throws on an
   * unknown or ambiguous project (ProjectLookupError), an `ai_instructions`
   * link pointing to a project note, or frontmatter that cannot be edited line by line.
   */
  async plan(query: string, request: ProjectEditRequest): Promise<ProjectEditPlan> {
    const { project, vaultFiles, projectPaths } = await this.projectService.findProject(query);
    const projectPath = project.path;
    const rawProject = await this.vault.readFile(projectPath);
    const before = readBeforeFrontmatter(rawProject);

    const updates: FrontmatterUpdate[] = [];
    if (request.status !== undefined) updates.push(['status', request.status]);
    if (request.goal !== undefined) updates.push(...ownGoalUpdates(request.goal, projectPath, before));

    const instructionsAction = request.instructions === undefined
      ? ({ kind: 'none' } as const)
      : await this.planInstructions(projectPath, before, vaultFiles, projectPaths, request.instructions);

    let room: ProjectRoom | null = null;
    if (instructionsAction.kind === 'create-room' || instructionsAction.kind === 'migrate-legacy') {
      room = instructionsAction.room;
      updates.push(aiInstructionsUpdate(room));
    }

    const nextProject = updates.length === 0 ? rawProject : setFrontmatterKeys(rawProject, updates);
    const after = updates.length === 0 ? before : readBeforeFrontmatter(nextProject);

    const changedFields: ProjectEditField[] = [];
    if (request.status !== undefined && !isDeepStrictEqual(before.status, after.status)) {
      changedFields.push('status');
    }
    if (
      request.goal !== undefined &&
      (Object.hasOwn(before, GOAL_LINK_KEY) !== Object.hasOwn(after, GOAL_LINK_KEY) ||
        !isDeepStrictEqual(before[GOAL_LINK_KEY], after[GOAL_LINK_KEY]))
    ) {
      changedFields.push('goal');
    }
    if (instructionsAction.kind !== 'none') {
      changedFields.push('instructions');
    }

    const changed = nextProject !== rawProject || instructionsAction.kind !== 'none';
    return {
      projectPath,
      rawProject,
      nextProject,
      instructionsAction,
      changed,
      changedFields,
      room,
    };
  }

  /**
   * Applies `plan`. Writes nothing when `plan.changed` is false. On a failure
   * partway through, removes any room files/folders made in this run and
   * restores any overwritten note.
   */
  async write(plan: ProjectEditPlan): Promise<void> {
    if (!plan.changed) return;
    const action = plan.instructionsAction;

    if (action.kind === 'none') {
      if (plan.nextProject !== plan.rawProject) {
        await this.vault.writeFile(plan.projectPath, plan.nextProject);
      }
      return;
    }

    if (action.kind === 'update-existing') {
      await this.vault.writeFile(action.path, action.next);
      if (plan.nextProject !== plan.rawProject) {
        try {
          await this.vault.writeFile(plan.projectPath, plan.nextProject);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const restored = await this.vault.writeFile(action.path, action.current).then(() => true, () => false);
          throw new TcoError('io_error', restored
            ? `${msg} ${action.path} was restored.`
            : `${msg} ${action.path} was already updated and could not be restored.`);
        }
      }
      return;
    }

    // create-room or migrate-legacy: create room -> write project note -> (trash legacy note)
    const files: string[] = [];
    const folders: string[] = [];
    let projectNoteWritten = false;
    const create = async (path: string, content: string): Promise<void> => {
      if (!(await this.vault.createFile(path, content))) {
        throw new TcoError('conflict', `${path} appeared while the AI room was being made; run the command again.`);
      }
      files.push(path);
    };

    try {
      await this.vault.ensureVaultDir(action.room.path, folders);
      for (const [path, content] of roomFiles(action.room, action.agentsContent)) {
        await create(path, content);
      }
      await this.vault.ensureVaultDir(action.room.sources, folders);
      await this.vault.writeFile(plan.projectPath, plan.nextProject);
      projectNoteWritten = true;
      if (action.kind === 'migrate-legacy') {
        await this.vault.moveToTrash(action.legacyPath);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (projectNoteWritten) {
        const restored = await this.vault.writeFile(plan.projectPath, plan.rawProject).then(() => true, () => false);
        if (!restored) {
          throw new TcoError('io_error', `${msg} Could not restore ${plan.projectPath}; the new AI room ${action.room.path} was kept so ai_instructions stays valid.`);
        }
      }
      if (files.length === 0 && folders.length === 0) throw err;
      const left: string[] = [];
      for (const path of files.reverse()) await this.vault.removeMadeFile(path).catch(() => left.push(path));
      for (const path of folders.reverse()) await this.vault.removeMadeFolder(path).catch(() => left.push(path));
      const code = left.length === 0 && classifyError(err).code === 'conflict' ? 'conflict' : 'io_error';
      throw new TcoError(code, left.length === 0
        ? `${msg} Nothing this run made is left.`
        : `${msg} What this run made could not all be removed; remove these by hand before running it again: ${left.join(', ')}`);
    }
  }

  /**
   * Where `--instructions` would land for the project note `rawProject` at `projectPath`, decided as `plan` decides
   * it (the note read as edit reads it, the link against `vaultFiles`, ProjectService.findProject's Markdown notes),
   * without writing. Read-only, so `tco project talk` can check that its example writes the instructions it names.
   * Throws when the frontmatter does not load or the linked note cannot be read, as edit does.
   */
  async instructionsTarget(
    rawProject: string,
    projectPath: string,
    vaultFiles: readonly string[],
    projectPaths: ReadonlySet<string>,
  ): Promise<InstructionsTarget> {
    return this.targetOf(projectPath, readBeforeFrontmatter(rawProject), vaultFiles, projectPaths);
  }

  private async targetOf(
    projectPath: string,
    before: Record<string, unknown>,
    vaultFiles: readonly string[],
    projectPaths: ReadonlySet<string>,
  ): Promise<InstructionsTarget> {
    const link = readProjectInstructionsLink(before);
    const linkedPath = link ? resolveLink(link, projectPath, vaultFiles) : null;
    if (linkedPath === null) return { kind: 'new-room' };
    // One file on disk under two spellings (a symlinked projects folder) is still the project note: compare real paths.
    if (linkedPath === projectPath || this.vault.isSameFile(linkedPath, projectPath)) {
      return { kind: 'project-note', path: linkedPath, self: true };
    }
    if (projectPaths.has(linkedPath) || [...projectPaths].some(path => this.vault.isSameFile(path, linkedPath))) {
      return { kind: 'project-note', path: linkedPath, self: false };
    }
    const current = await this.vault.readFile(linkedPath);
    return this.isLegacyInstructionsNote(current)
      ? { kind: 'legacy-note', path: linkedPath, current }
      : { kind: 'in-place', path: linkedPath, current };
  }

  private async planInstructions(
    projectPath: string,
    before: Record<string, unknown>,
    vaultFiles: readonly string[],
    projectPaths: ReadonlySet<string>,
    rawInstructions: string,
  ): Promise<InstructionsWriteAction> {
    const body = rawInstructions.replace(/\r\n/g, '\n').trim();
    const target = await this.targetOf(projectPath, before, vaultFiles, projectPaths);
    switch (target.kind) {
      case 'project-note':
        throw new TcoError('conflict', target.self
          ? `ai_instructions in ${projectPath} links to the project note itself; refusing to overwrite the project note. Nothing was written.`
          : `ai_instructions in ${projectPath} links to another project note (${target.path}); refusing to overwrite a project note. Nothing was written.`);
      case 'legacy-note': {
        const room = this.allocateRoom(projectPath);
        const agentsContent = replaceBody(legacyToAgents(target.current), body);
        return { kind: 'migrate-legacy', legacyPath: target.path, room, agentsContent };
      }
      case 'in-place': {
        const next = replaceBody(target.current, body);
        if (next === target.current) return { kind: 'none' };
        return { kind: 'update-existing', path: target.path, current: target.current, next };
      }
      case 'new-room': {
        // No room yet (ai_instructions unset or target does not exist):
        // empty text makes nothing (ProjectInstructionsStore.saveNow).
        if (!body) return { kind: 'none' };
        const room = this.allocateRoom(projectPath);
        return { kind: 'create-room', room, agentsContent: `${body}\n` };
      }
    }
  }

  private allocateRoom(projectPath: string): ProjectRoom {
    const roomsRoot = this.pathService.getAiProjectsPath();
    this.vault.resolve(roomsRoot);
    const basename = projectPath.slice(projectPath.lastIndexOf('/') + 1, -'.md'.length);
    return projectRoom(roomsRoot, basename, taken => this.vault.fileExists(taken));
  }

  private isLegacyInstructionsNote(content: string): boolean {
    try {
      return isProjectInstructionsFrontmatter(this.frontmatterService.noteFromText(content).frontmatter);
    } catch {
      return false;
    }
  }
}
