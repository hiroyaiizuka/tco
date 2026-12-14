import type { ServiceContainer } from '../cli.js';
import { aiTaskSpecOf, PROMPT_FILE, readAiTaskRequest, type AiTaskOptions } from '../services/aiTaskRequest.js';
import { markerFromOptions, markerFrontmatterLines, type ExternalMarker } from '../services/externalMarker.js';
import { goalsFolderOf, type GoalWarning } from '../services/GoalService.js';
import { duplicateMarkerWarnings, findMarkedTask, withMarkerLock, type MarkedTaskFound } from '../services/markedTask.js';
import {
  collectTaskActionTokens, parseTaskActionTokens, resolvePendingTaskActions, revalidateResolvedTaskActions,
  type TaskActionToken,
} from '../services/taskActionInput.js';
import { chooseTaskGoal, chooseTaskGoalAgain, goalRef, newTaskGoal, type TaskGoalChoice } from '../services/taskGoal.js';
import {
  chooseParentTask, inheritedParentProject, parentTaskRef, parentTaskValue, revalidateParentTaskChoice,
  type ParentTaskChosen,
} from '../services/taskParent.js';
import { aiTaskNotice, isAiTask } from '../utils/aiTask.js';
import { aiTaskBody, checkedAiTaskFrontmatter, storedPrompt } from '../utils/aiTaskNote.js';
import { resolveDate, isValidTime } from '../utils/date.js';
import type { LockTiming } from '../utils/fileLock.js';
import { generateTaskId } from '../utils/id.js';
import { formatOutput } from '../utils/output.js';
import { checkQuery, isSafeString, MAX_TASK_NAME_LENGTH, MAX_ESTIMATE_MINUTES, MAX_REMIND_MINUTES } from '../utils/security.js';
import { formatTaskActionsSummary, taskActionsFrontmatterLines } from '../utils/taskActions.js';
import { displayTitle } from '../utils/taskTitle.js';
import { failCommand, TcoError } from '../utils/tcoError.js';
import { stdinReader } from '../utils/textInput.js';

export interface AddOptions extends AiTaskOptions {
  json: boolean;
  date?: string;
  time?: string;
  estimate?: number;
  project?: string;
  /** The task's goal by vault path, note name or display name. */
  goal?: string;
  /** Parent task selector (`tc-task-<id>`, `"running"`, or `"title:<name>"`). */
  parent?: string;
  remind?: number;
  /** Where the task comes from outside TaskChute, with sourceId: a note with both on the day is not added again. */
  source?: string;
  sourceId?: string;
  actionUrl?: string[];
  openIn?: string[];
  actionAi?: string[];
  /** Exact CLI option order for action flags, recorded by Commander. */
  actionTokens?: readonly TaskActionToken[];
}

/** What a written note's output needs besides the options. */
interface Written {
  filePath: string;
  goal: TaskGoalChoice | undefined;
  goalLines: { lines: readonly string[]; warnings: GoalWarning[] } | undefined;
  parentChoice: ParentTaskChosen | undefined;
}

export async function addCommand(
  services: ServiceContainer,
  name: string,
  options: AddOptions = { json: false },
  readStdin: () => Promise<string> = stdinReader(PROMPT_FILE),
  now: Date = new Date(),
  lockTiming?: LockTiming,
): Promise<void> {
  try {
    checkTaskName(name);
    const dateKey = resolveDate(options.date, now);
    const taskId = generateTaskId();
    const frontmatter = newTaskFrontmatter(dateKey, taskId, options);
    // Every check of the arguments alone comes first: a wrong one fails the same whether or not the task is there.
    const marker = markerFromOptions(options.source, options.sourceId);
    const goalQuery = options.goal === undefined ? undefined : checkQuery('--goal', options.goal);
    const pendingActions = parseTaskActionTokens(collectTaskActionTokens(options));
    const aiSpec = aiTaskSpecOf(options);

    // Found without a lock, the add writes nothing at all (not even a lock file), and reads nothing more.
    const found = marker && await findMarkedTask(services.taskLoaderService, marker, dateKey, now);
    if (found) {
      printFound(found, options.json);
      return;
    }

    const taskFolderPath = services.pathService.getTaskFolderPath();

    // Before the AI request: its stdin is not drained for a goal, parent, or action refused anyway.
    let goal: TaskGoalChoice | undefined;
    if (goalQuery !== undefined) {
      goal = await chooseTaskGoal(services.goalService, goalQuery);
    }

    const candidateFilePath = nextAvailableTaskFilePath(services.vault, taskFolderPath, name);
    let parentChoice: ParentTaskChosen | undefined;
    if (options.parent !== undefined) {
      parentChoice = await chooseParentTask(services, options.parent, {
        childFilePath: candidateFilePath,
        isNewChild: true,
        now,
      });
      if (options.project === undefined && options.goal === undefined) {
        inheritedParentProject(parentChoice.parent, candidateFilePath, parentChoice.vaultFiles);
      }
    }

    const actions = await resolvePendingTaskActions(services, pendingActions, { now });

    const request = aiSpec && await readAiTaskRequest(services, aiSpec, options, readStdin);
    const ai = request && { ...request, ...checkedAiTaskFrontmatter(request.spec) };

    if (goal && options.promptFile === '-') {
      goal = await chooseTaskGoalAgain(services.goalService, goal);
    }
    if (options.promptFile === '-' && actions.some(action => action.type === 'run_ai_task')) {
      await revalidateResolvedTaskActions(services, actions);
    }

    const write = async (): Promise<Written> => {
      // Named after everything is checked and read (a prompt on stdin can take a while), so the name is still free.
      const filePath = nextAvailableTaskFilePath(services.vault, taskFolderPath, name);
      let chosenParent = parentChoice;
      if (chosenParent && (options.promptFile === '-' || filePath !== candidateFilePath)) {
        const revalidated = await revalidateParentTaskChoice(services, chosenParent, {
          childFilePath: filePath,
          isNewChild: true,
        });
        if (revalidated.parent) chosenParent = revalidated;
      }

      const bodyContent = ai ? aiTaskBody(name, ai.prompt) : `\n# ${name}\n`;

      let chosenGoal = goal;
      let parentLines: readonly string[] | undefined;
      let inheritedDirectGoal = false;
      if (chosenParent) {
        parentLines = parentTaskValue(chosenParent.parent.filePath, filePath, chosenParent.vaultFiles).lines;
        if (options.project === undefined && options.goal === undefined) {
          const inherited = inheritedParentProject(chosenParent.parent, filePath, chosenParent.vaultFiles);
          if (inherited.project !== undefined) {
            frontmatter.project = inherited.project;
          } else if (inherited.projectPath !== undefined) {
            frontmatter.project_path = inherited.projectPath;
          }
          if (services.goalService.isEnabled()) {
            const loaded = await services.goalService.loadGoalNotes();
            const resolvedParentGoal = await services.goalService.resolveTaskGoal(
              chosenParent.parent.filePath,
              chosenParent.parent.frontmatter,
              loaded,
            );
            if (resolvedParentGoal && resolvedParentGoal.source === 'task') {
              chosenGoal = { goal: resolvedParentGoal.goal, goalsFolder: goalsFolderOf(loaded), loaded };
              inheritedDirectGoal = true;
            }
          }
        }
      }

      const goalLines = chosenGoal?.goal
        ? await newTaskGoal(services.goalService, chosenGoal, filePath, frontmatter, { keepOwnGoalWhenMatchingProject: inheritedDirectGoal })
        : undefined;
      const actionLines = taskActionsFrontmatterLines(actions);

      await services.frontmatterService.createFile(filePath, frontmatter, bodyContent, [
        ...ai?.lines ?? [],
        ...goalLines?.lines ?? [],
        ...parentLines ?? [],
        ...actionLines,
        ...marker ? markerFrontmatterLines(marker) : [],
      ]);
      return { filePath, goal: chosenGoal, goalLines, parentChoice: chosenParent };
    };

    // One add per marker at a time on this machine: the look again and the write happen under its lock.
    const outcome: { found: MarkedTaskFound } | { written: Written } = marker
      ? await withMarkerLock(services.vault, taskFolderPath, marker, async () => {
          const foundNow = await findMarkedTask(services.taskLoaderService, marker, dateKey, now);
          return foundNow ? { found: foundNow } : { written: await write() };
        }, lockTiming)
      : { written: await write() };
    if ('found' in outcome) {
      printFound(outcome.found, options.json);
      return;
    }

    const { filePath, goalLines } = outcome.written;
    const goalChoice = outcome.written.goal;
    const parentRef = outcome.written.parentChoice ? parentTaskRef(outcome.written.parentChoice) : undefined;
    const aiFields = ai && {
      isAiTask: isAiTask(ai.frontmatter),
      ai: {
        host: ai.spec.host,
        args: ai.spec.args,
        cwd: ai.spec.cwd ?? null,
        recipe: ai.spec.recipePath ?? null,
        promptLength: storedPrompt(ai.prompt).length,
      },
    };

    if (options.json) {
      console.log(formatOutput({
        success: true,
        taskId,
        name,
        filePath,
        date: dateKey,
        scheduledTime: frontmatter.scheduled_time,
        reminderTime: frontmatter.reminder_time,
        ...aiFields,
        ...(goalChoice && goalLines ? { goal: goalRef(goalChoice), warnings: goalLines.warnings } : {}),
        ...(parentRef ? { parent: parentRef } : {}),
        ...(actions.length > 0 ? { actions } : {}),
        ...(marker ? markerFields(marker, false) : {}),
      }, true));
    } else {
      console.log(`Created task: ${name}`);
      console.log(`  ID: ${taskId}`);
      console.log(`  Date: ${dateKey}`);
      console.log(`  File: ${filePath}`);
      if (frontmatter.scheduled_time) console.log(`  Time: ${frontmatter.scheduled_time}`);
      if (frontmatter.reminder_time) console.log(`  Reminder: ${frontmatter.reminder_time}`);
      if (marker) console.log(`  Source: ${marker.source} ${marker.id}`);
      if (goalChoice?.goal) {
        const via = goalLines?.lines.length === 0 ? ', through its project' : '';
        console.log(`  Goal: ${goalChoice.goal.name} (${goalChoice.goal.path}${via})`);
      }
      if (parentRef) console.log(`  Parent: ${parentRef.title} (${parentRef.taskId})`);
      if (actions.length > 0) console.log(`  Actions: ${formatTaskActionsSummary(actions)}`);
      for (const warning of goalLines?.warnings ?? []) console.log(`Warning: ${warning.message}`);
      if (ai) console.log(aiTaskNotice(ai.spec.host, frontmatter.scheduled_time as string | undefined));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}

function checkTaskName(name: string): void {
  if (/[\\/]/.test(name) || name.includes('..')) {
    throw new TcoError('invalid_argument', `Invalid task name: "${name}". Task name must not contain "/", "\\\\", or "..".`);
  }
  if (!isSafeString(name)) {
    throw new TcoError('invalid_argument', 'Invalid task name: contains control characters. Task name must not contain control characters or null bytes.');
  }
  if (name.length > MAX_TASK_NAME_LENGTH) {
    throw new TcoError('invalid_argument', `Invalid task name: too long (${name.length} chars). Maximum is ${MAX_TASK_NAME_LENGTH} characters.`);
  }
}

/** The new note's own keys from --time, --estimate, --project and --remind, each checked. */
function newTaskFrontmatter(dateKey: string, taskId: string, options: AddOptions): Record<string, unknown> {
  const frontmatter: Record<string, unknown> = {
    target_date: dateKey,
    taskId,
    tags: ['task'],
  };

  if (options.time) {
    // Validate HH:mm format with range check (0-23 hours, 0-59 minutes)
    if (!isValidTime(options.time)) {
      throw new TcoError('invalid_argument', `Invalid time format: "${options.time}". Use HH:mm (0-23 hours, 0-59 minutes).`);
    }
    frontmatter.scheduled_time = options.time;
  }

  if (options.estimate !== undefined) {
    if (!Number.isFinite(options.estimate) || options.estimate < 0 || options.estimate > MAX_ESTIMATE_MINUTES) {
      throw new TcoError('invalid_argument', `Invalid estimate value: "${options.estimate}". Must be 0-${MAX_ESTIMATE_MINUTES} minutes.`);
    }
    frontmatter.estimatedMinutes = options.estimate;
  }

  if (options.project) {
    frontmatter.project = options.project;
  }

  // Calculate reminder_time from --remind and --time
  if (options.remind !== undefined) {
    if (!options.time) {
      throw new TcoError('invalid_argument', '--remind requires --time to be set.');
    }
    if (!Number.isFinite(options.remind) || options.remind < 0 || options.remind > MAX_REMIND_MINUTES) {
      throw new TcoError('invalid_argument', `Invalid remind value: "${options.remind}". Must be 0-${MAX_REMIND_MINUTES} minutes.`);
    }
    const [h, m] = options.time.split(':').map(Number);
    const totalMinutes = h * 60 + m - options.remind;
    if (totalMinutes < 0) {
      throw new TcoError('invalid_argument', 'Reminder time would be before midnight. Adjust --remind value.');
    }
    const rh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
    const rm = String(totalMinutes % 60).padStart(2, '0');
    frontmatter.reminder_time = `${rh}:${rm}`;
  }
  return frontmatter;
}

function markerFields(marker: ExternalMarker, alreadyExists: boolean) {
  return { alreadyExists, externalSource: marker.source, externalId: marker.id };
}

/**
 * The note the add found, with its values as they are now (not the name or time this add was given), so a
 * caller sees that the item was renamed or moved since. Nothing was written.
 */
function printFound(found: MarkedTaskFound, json: boolean): void {
  const { task } = found;
  const marker = task.externalMarker as ExternalMarker;
  const warnings = duplicateMarkerWarnings(found);
  if (json) {
    console.log(formatOutput({
      success: true,
      taskId: task.taskId ?? null,
      name: displayTitle(task),
      filePath: task.filePath,
      date: found.date,
      scheduledTime: task.scheduledTime ?? null,
      reminderTime: task.reminderTime ?? null,
      ...markerFields(marker, true),
      ...(warnings.length > 0 ? { warnings } : {}),
    }, true));
    return;
  }
  console.log(`Already exists: ${displayTitle(task)}`);
  console.log(`  ID: ${task.taskId ?? '-'}`);
  console.log(`  Date: ${found.date}`);
  console.log(`  File: ${task.filePath}`);
  if (task.scheduledTime) console.log(`  Time: ${task.scheduledTime}`);
  if (task.reminderTime) console.log(`  Reminder: ${task.reminderTime}`);
  console.log(`  Source: ${marker.source} ${marker.id}`);
  for (const warning of warnings) console.log(`Warning: ${warning.message}`);
}

/** Pick the next free vault path in `taskFolderPath` for `name`: `name.md`, `name (1).md`, ... */
function nextAvailableTaskFilePath(
  vault: Pick<ServiceContainer['vault'], 'fileExists'>,
  taskFolderPath: string,
  name: string,
): string {
  let fileName = name;
  let counter = 1;
  while (vault.fileExists(`${taskFolderPath}/${fileName}.md`)) {
    fileName = `${name} (${counter})`;
    counter++;
  }
  return `${taskFolderPath}/${fileName}.md`;
}
