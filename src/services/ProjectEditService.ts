/**
 * tco project edit: edits a project note's status, goal and AI instructions.
 * Frontmatter is edited line by line (utils/noteText.ts), leaving every other
 * line and the body untouched byte for byte. AI instructions follow the plugin's
 * ProjectInstructionsStore (replaceBody on an existing room, migration of an old
 * `taskchute_kind: project-instructions` note into a new room, or creating a new
 * room when instructions are non-empty, in the folder its save picks: roomPlan.ts).
 * Everything is planned before writing,
 * every note is written only over the version it was chosen by, and partial
 * writes are rolled back on failure (noteEdits.ts).
 */
import { isDeepStrictEqual } from 'node:util';
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
import { TcoError } from '../utils/tcoError.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { ProjectService } from './ProjectService.js';
import type { ProjectStatus } from './ProjectCreateService.js';
import { afterUndo, NoteReads, NoteWrites, type NoteEdit } from './noteEdits.js';
import { GOAL_LINK_KEY, isProjectInstructionsFrontmatter } from './goalConfig.js';
import { PROJECT_INSTRUCTIONS_LINK_KEY, readProjectInstructionsLink } from './projectConfig.js';
import { legacyToAgents, replaceBody, roomLinkValue, type ProjectRoom } from './projectRoom.js';
import { blankMadeAgents, madeOutside, planRoom, removeMade, undoOutcome, whyKeepRoom, writeRoom, type MadeInVault, type RoomPlan } from './roomPlan.js';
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
  { kind: 'unchanged'; note: NoteEdit } |
  { kind: 'update-existing'; note: NoteEdit } |
  { kind: 'create-room'; room: RoomPlan } |
  { kind: 'migrate-legacy'; note: NoteEdit; room: RoomPlan };

/** Every edit and write decided whole before anything on disk is touched. */
export interface ProjectEditPlan {
  projectPath: string;
  project: NoteEdit;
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
  | { kind: 'new-room'; brokenLink: string | null } |
  { kind: 'project-note'; path: string; self: boolean } |
  { kind: 'legacy-note'; path: string; read: VaultFileSnapshot } |
  { kind: 'in-place'; path: string; read: VaultFileSnapshot };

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
   * `notes` are the ones read for the request already.
   */
  async plan(query: string, request: ProjectEditRequest, notes: NoteReads): Promise<ProjectEditPlan> {
    const { project, vaultFiles, projectPaths } = await this.projectService.findProject(query, notes.readText);
    const projectPath = project.path;
    const read = await notes.read(projectPath);
    const rawProject = read.content;
    const before = readBeforeFrontmatter(rawProject);

    const updates: FrontmatterUpdate[] = [];
    if (request.status !== undefined) updates.push(['status', request.status]);
    if (request.goal !== undefined) updates.push(...ownGoalUpdates(request.goal, projectPath, before));

    const instructionsAction = request.instructions === undefined
      ? ({ kind: 'none' } as const)
      : await this.planInstructions(projectPath, before, vaultFiles, projectPaths, request.instructions, notes);

    let room: ProjectRoom | null = null;
    if (instructionsAction.kind === 'create-room' || instructionsAction.kind === 'migrate-legacy') {
      room = instructionsAction.room.room;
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
    const changesInstructions = instructionsAction.kind !== 'none' && instructionsAction.kind !== 'unchanged';
    if (changesInstructions) {
      changedFields.push('instructions');
    }

    const changed = nextProject !== rawProject || changesInstructions;
    return {
      projectPath,
      project: { path: projectPath, read, next: nextProject },
      instructionsAction,
      changed,
      changedFields,
      room,
    };
  }

  /**
   * Applies `plan`, once every note it goes by is found to be as it was read: with nothing to write too, for a
   * note may not be as asked any more. On a failure partway through, removes any room files/folders made in this
   * run and restores any overwritten note, each only while nobody changed it since.
   */
  async write({ project, instructionsAction: action }: ProjectEditPlan): Promise<void> {
    const instructions = 'note' in action ? [action.note] : [];
    const filled = 'room' in action && action.room.fill ? [action.room.fill] : [];
    for (const { path, read } of [...instructions, ...filled, project]) await this.vault.assertUnchanged(path, read);

    const notes = new NoteWrites(this.vault);
    if (action.kind === 'create-room' || action.kind === 'migrate-legacy') return this.writeWithRoom(project, action, notes);
    for (const note of instructions) await notes.write(note);
    try {
      await notes.write(project);
    } catch (err) {
      if (action.kind !== 'update-existing') throw err;
      const restored = (await notes.takeBack()).length === 0;
      throw afterUndo(err, restored, restored
        ? `${action.note.path} was restored.`
        : `${action.note.path} was already updated and could not be restored. Look at it as it is now: what tco wrote may still be there.`);
    }
  }

  /** Create the room -> write the project note -> trash the old instructions note, if there is one. */
  private async writeWithRoom(
    project: NoteEdit,
    action: Extract<InstructionsWriteAction, { room: RoomPlan }>,
    notes: NoteWrites,
  ): Promise<void> {
    const made: MadeInVault = { files: [], folders: [], filled: false };
    // The filled AGENTS.md is taken back only after the project note: it stays while the note may still link to it.
    const room = new NoteWrites(this.vault);
    try {
      await writeRoom(this.vault, action.room, made, room);
      await notes.write(project);
      if (action.kind === 'migrate-legacy') await this.vault.moveToTrash(action.note.path, action.note.read);
    } catch (err) {
      const notRestored = await notes.takeBack();
      if (notRestored.includes(project.path)) {
        throw afterUndo(err, false, `Could not restore ${notRestored.join(', ')}; the AI room ${action.room.room.path} was kept so ai_instructions stays valid. Look at them as they are now.`);
      }
      if (made.files.length === 0 && made.folders.length === 0 && !made.filled) throw err;
      const at = action.room.room.path;
      const why = await whyKeepRoom(this.vault, action.room, made, {
        root: this.pathService.getAiProjectsPath(), projects: this.pathService.getProjectFolderPath(), except: project.path,
      });
      // In a room it keeps too, this project's text comes out of AGENTS.md: it is no instructions of the note that took it.
      const undone = why === null
        ? await removeMade(this.vault, made)
        : [...await blankMadeAgents(this.vault, made, action.room.room.agents), ...await removeMade(this.vault, madeOutside(made, at))];
      const left = [...notRestored, ...await room.takeBack(), ...undone];
      throw afterUndo(err, left.length === 0 && why === null, undoOutcome(why === null ? null : { room: at, why }, left));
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
    return this.targetOf(projectPath, readBeforeFrontmatter(rawProject), vaultFiles, projectPaths, new NoteReads(this.vault));
  }

  private async targetOf(
    projectPath: string,
    before: Record<string, unknown>,
    vaultFiles: readonly string[],
    projectPaths: ReadonlySet<string>,
    notes: NoteReads,
  ): Promise<InstructionsTarget> {
    const link = readProjectInstructionsLink(before);
    const linkedPath = link ? resolveLink(link, projectPath, vaultFiles) : null;
    if (linkedPath === null) return { kind: 'new-room', brokenLink: link };
    // One file on disk under two spellings (a symlinked projects folder) is still the project note: compare real paths.
    if (linkedPath === projectPath || this.vault.isSameFile(linkedPath, projectPath)) {
      return { kind: 'project-note', path: linkedPath, self: true };
    }
    if (projectPaths.has(linkedPath) || [...projectPaths].some(path => this.vault.isSameFile(path, linkedPath))) {
      return { kind: 'project-note', path: linkedPath, self: false };
    }
    const read = await notes.read(linkedPath);
    return { kind: this.isLegacyInstructionsNote(read.content) ? 'legacy-note' : 'in-place', path: linkedPath, read };
  }

  private async planInstructions(
    projectPath: string,
    before: Record<string, unknown>,
    vaultFiles: readonly string[],
    projectPaths: ReadonlySet<string>,
    rawInstructions: string,
    notes: NoteReads,
  ): Promise<InstructionsWriteAction> {
    const body = rawInstructions.replace(/\r\n/g, '\n').trim();
    const target = await this.targetOf(projectPath, before, vaultFiles, projectPaths, notes);
    switch (target.kind) {
      case 'project-note':
        throw new TcoError('conflict', target.self
          ? `ai_instructions in ${projectPath} links to the project note itself; refusing to overwrite the project note. Nothing was written.`
          : `ai_instructions in ${projectPath} links to another project note (${target.path}); refusing to overwrite a project note. Nothing was written.`);
      case 'legacy-note': {
        const { path, read } = target;
        const room = await this.planRoom(projectPath, vaultFiles, projectPaths, null, replaceBody(legacyToAgents(read.content), body));
        return { kind: 'migrate-legacy', note: { path, read, next: read.content }, room };
      }
      case 'in-place': {
        const { path, read } = target;
        const next = replaceBody(read.content, body);
        return { kind: next === read.content ? 'unchanged' : 'update-existing', note: { path, read, next } };
      }
      case 'new-room': {
        // No room yet (ai_instructions unset or target does not exist):
        // empty text makes nothing (ProjectInstructionsStore.saveNow).
        if (!body) return { kind: 'none' };
        return { kind: 'create-room', room: await this.planRoom(projectPath, vaultFiles, projectPaths, target.brokenLink, `${body}\n`) };
      }
    }
  }

  /**
   * The room `agentsText` is saved to, as the plugin's save picks it: a broken link's folder first, when it is left.
   * The project notes join the vault's (a symlinked projects folder is one the vault-wide walk skips).
   */
  private async planRoom(
    projectPath: string,
    vaultFiles: readonly string[],
    projectPaths: ReadonlySet<string>,
    brokenLink: string | null,
    agentsText: string,
  ): Promise<RoomPlan> {
    const root = this.pathService.getAiProjectsPath();
    this.vault.resolve(root);
    const basename = projectPath.slice(projectPath.lastIndexOf('/') + 1, -'.md'.length);
    const notes = [...new Set([...vaultFiles, ...projectPaths])].sort();
    return planRoom(this.vault, { root, basename, projectPath, vaultFiles: notes, brokenLink, agentsText, writesText: true });
  }

  private isLegacyInstructionsNote(content: string): boolean {
    try {
      return isProjectInstructionsFrontmatter(this.frontmatterService.noteFromText(content).frontmatter);
    } catch {
      return false;
    }
  }
}
