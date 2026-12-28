import type { RunningTaskRecord, TaskData, TaskInstance } from '../types/index.js';
import type { VaultService } from './VaultService.js';
import { isRunPlace, rowsOfNote, type TaskLoaderService } from './TaskLoaderService.js';
import { DayStateService } from './DayStateService.js';
import type { ExecutionLogService } from './ExecutionLogService.js';
import type { RunningTaskService } from './RunningTaskService.js';
import type { LastAiRun, LastAiRunService } from './LastAiRunService.js';
import type { GoalNote, GoalService, GoalWarning } from './GoalService.js';
import type { LoadedProject, ProjectService, ProjectWarning } from './ProjectService.js';
import type { GoalStatus } from './goalConfig.js';
import { notesOfRecords, type TaskRecord } from './notesOfRecords.js';
import { normalizeReminderTime } from './FrontmatterService.js';
import { goalSections } from './goalSections.js';
import { shortenGoalField } from './aiContextPrompt.js';
import { formatDate, timeToSeconds } from '../utils/date.js';
import { commentView, dayComments, normalizeDayComments } from '../utils/dayComments.js';
import { taskRow } from '../utils/output.js';
import { displayTitle } from '../utils/taskTitle.js';
import { isAiTask } from '../utils/aiTask.js';
import { aiTaskHost, readAiTaskLink } from '../utils/aiTaskRead.js';

export type TodayTaskRow = ReturnType<typeof taskRow>;
export type TodayDayComment = ReturnType<typeof commentView>;
export type TodayWarning = ProjectWarning | GoalWarning;

export interface TodayGoalSummary {
  path: string;
  name: string;
  status: GoalStatus;
  due: string | null;
  purpose: string;
  successLine: string;
}

export interface TodayProjectRef {
  path: string;
  name: string;
  status: string;
}

export interface TodayProjectGroup {
  project: TodayProjectRef | null;
  tasks: TodayTaskRow[];
}

export interface TodayGoalGroup {
  goal: TodayGoalSummary | null;
  projects: TodayProjectGroup[];
}

export interface TodayRunningTask {
  taskId: string | null;
  title: string;
  taskTitle: string;
  taskPath: string;
  date: string;
  startTime: string;
  instanceId: string | null;
  slotKey: string | null;
  isAiTask: boolean;
}

export interface TodayScheduledAiTask {
  taskId: string | null;
  name: string;
  title: string;
  filePath: string;
  scheduledTime: string;
  aiHost: string;
  state: 'idle' | 'running' | 'done';
  /** Its `status` is how the process ended; `outcome`, when there is one, is what became of the work. */
  lastRun: LastAiRun | null;
}

export interface TodayUnfinishedTask {
  taskId: string | null;
  name: string;
  title: string;
  filePath: string;
  targetDate: string;
  scheduledTime: string | null;
  estimatedMinutes: number | null;
  project: string | null;
  isAiTask: boolean;
}

export interface TodayOverview {
  date: string;
  yesterdayDate: string;
  goalFeature: 'on' | 'off';
  taskCount: number;
  dayComments: TodayDayComment[];
  groups: TodayGoalGroup[];
  runningTasks: TodayRunningTask[];
  scheduledAiTasks: TodayScheduledAiTask[];
  yesterdayUnfinished: TodayUnfinishedTask[];
  warnings: TodayWarning[];
}

export interface TodayOptions {
  /** Called for each warning about the AI runs (LastAiRunService); the command still returns. */
  onAiRunWarning?: (message: string) => void;
}

type LoadedDay = Awaited<ReturnType<TaskLoaderService['loadDay']>>;

function byProjectName(left: TodayProjectRef, right: TodayProjectRef): number {
  return left.name.localeCompare(right.name, 'ja') || left.path.localeCompare(right.path, 'en');
}

function compareOptionalTime(a: string | null, b: string | null): number {
  const secA = a ? timeToSeconds(a) : undefined;
  const secB = b ? timeToSeconds(b) : undefined;
  if (secA !== undefined && secB !== undefined) return secA - secB;
  if (secA !== undefined) return -1;
  if (secB !== undefined) return 1;
  if (a !== null && b !== null) return a.localeCompare(b, 'en');
  if (a !== null) return -1;
  if (b !== null) return 1;
  return 0;
}

function deduplicateWarnings(warnings: readonly TodayWarning[]): TodayWarning[] {
  const seen = new Set<string>();
  const unique: TodayWarning[] = [];
  for (const warning of warnings) {
    const key = `${warning.code}\0${warning.path}\0${warning.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(warning);
  }
  return unique;
}

/**
 * TodayService - Aggregates today's full map in one read-only pass:
 * today's task rows grouped by effective goal -> project, goal summaries,
 * running timers, today's scheduled AI tasks with latest runs, and
 * yesterday's unfinished one-off tasks.
 */
export class TodayService {
  constructor(
    private readonly vault: VaultService,
    private readonly taskLoaderService: TaskLoaderService,
    private readonly dayStateService: DayStateService,
    private readonly executionLogService: ExecutionLogService,
    private readonly runningTaskService: RunningTaskService,
    private readonly lastAiRunService: LastAiRunService,
    private readonly goalService: GoalService,
    private readonly projectService: ProjectService,
  ) {}

  async getToday(now: Date = new Date(), options: TodayOptions = {}): Promise<TodayOverview> {
    const todayKey = formatDate(now);
    const yesterdayKey = formatDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));

    const day = await this.taskLoaderService.loadDay(todayKey, now, { strictLog: true });
    const comments = normalizeDayComments(day.dayState.comments);
    const loadedGoals = await this.goalService.loadGoalNotes();
    const resolveProject = await this.projectService.loadTaskProjectResolver(loadedGoals);

    const { groups, projectWarnings } = await this.buildGroups(
      day.instances,
      comments,
      loadedGoals,
      resolveProject,
    );

    const runningRecords = await this.runningTaskService.listAll();
    const runningTasks = this.buildRunningTasks(runningRecords, day.tasks);
    const scheduledAiTasks = await this.buildScheduledAiTasks(
      day,
      todayKey,
      now,
      options.onAiRunWarning,
    );
    const yesterdayUnfinished = await this.buildYesterdayUnfinished(day, runningRecords, yesterdayKey, now);

    return {
      date: todayKey,
      yesterdayDate: yesterdayKey,
      goalFeature: loadedGoals.goalFeature,
      taskCount: day.instances.length,
      dayComments: dayComments(comments).map(commentView),
      groups,
      runningTasks,
      scheduledAiTasks,
      yesterdayUnfinished,
      warnings: deduplicateWarnings([...loadedGoals.warnings, ...projectWarnings]),
    };
  }

  private async buildGroups(
    instances: TaskInstance[],
    comments: ReturnType<typeof normalizeDayComments>,
    loadedGoals: Awaited<ReturnType<GoalService['loadGoalNotes']>>,
    resolveProject: (taskPath: string, frontmatter: Record<string, unknown>) => Promise<LoadedProject | null>,
  ): Promise<{ groups: TodayGoalGroup[]; projectWarnings: ProjectWarning[] }> {
    if (instances.length === 0) {
      return { groups: [], projectWarnings: [] };
    }

    const goalBuckets = new Map<string | null, Map<string | null, { project: TodayProjectRef | null; tasks: TodayTaskRow[] }>>();
    const referencedProjects = new Map<string, LoadedProject>();

    for (const inst of instances) {
      const row = taskRow(inst, comments);
      const resolvedGoal = loadedGoals.goalFeature === 'on'
        ? await this.goalService.resolveTaskGoal(inst.task.filePath, inst.task.frontmatter, loadedGoals)
        : null;
      const loadedProject = await resolveProject(inst.task.filePath, inst.task.frontmatter);
      if (loadedProject) referencedProjects.set(loadedProject.path, loadedProject);

      const goalKey = resolvedGoal?.goal.path ?? null;
      const projectKey = loadedProject?.path ?? null;
      let projectMap = goalBuckets.get(goalKey);
      if (!projectMap) {
        projectMap = new Map();
        goalBuckets.set(goalKey, projectMap);
      }
      let bucket = projectMap.get(projectKey);
      if (!bucket) {
        bucket = {
          project: loadedProject ? { path: loadedProject.path, name: loadedProject.name, status: loadedProject.status } : null,
          tasks: [],
        };
        projectMap.set(projectKey, bucket);
      }
      bucket.tasks.push(row);
    }

    const groups: TodayGoalGroup[] = [];
    const buildProjects = (projectMap: Map<string | null, { project: TodayProjectRef | null; tasks: TodayTaskRow[] }>): TodayProjectGroup[] => {
      const named: TodayProjectGroup[] = [];
      let noneGroup: TodayProjectGroup | null = null;
      for (const [key, entry] of projectMap.entries()) {
        if (key === null) noneGroup = entry;
        else named.push(entry);
      }
      named.sort((a, b) => byProjectName(a.project!, b.project!));
      return noneGroup ? [...named, noneGroup] : named;
    };

    if (loadedGoals.goalFeature === 'on') {
      for (const goal of loadedGoals.goals) {
        const projectMap = goalBuckets.get(goal.path);
        if (!projectMap) continue;
        groups.push({
          goal: await this.summarizeGoal(goal),
          projects: buildProjects(projectMap),
        });
      }
    }

    const ungrouped = goalBuckets.get(null);
    if (ungrouped) {
      groups.push({
        goal: null,
        projects: buildProjects(ungrouped),
      });
    }

    const projectWarnings = [...referencedProjects.values()].flatMap(project => project.warnings);
    return { groups, projectWarnings };
  }

  private async summarizeGoal(goal: GoalNote): Promise<TodayGoalSummary> {
    const raw = await this.vault.readFile(goal.path).catch(() => '');
    const sections = goalSections(raw);
    return {
      path: goal.path,
      name: goal.name,
      status: goal.status,
      due: goal.due,
      purpose: shortenGoalField(sections.purpose),
      successLine: shortenGoalField(sections.successLine),
    };
  }

  private buildRunningTasks(records: RunningTaskRecord[], tasks: TaskData[]): TodayRunningTask[] {
    return records.map(record => {
      const task = tasks.find(candidate => candidate.filePath === record.taskPath) ??
        (record.taskId ? tasks.find(candidate => candidate.taskId === record.taskId) : undefined);
      return {
        taskId: task?.taskId ?? record.taskId ?? null,
        title: task ? displayTitle(task) : record.taskTitle,
        taskTitle: record.taskTitle,
        taskPath: record.taskPath,
        date: record.date,
        startTime: record.startTime,
        instanceId: record.instanceId ?? null,
        slotKey: record.slotKey ?? null,
        isAiTask: task ? isAiTask(task.frontmatter) : false,
      };
    });
  }

  private async buildScheduledAiTasks(
    day: LoadedDay,
    todayKey: string,
    now: Date,
    onAiRunWarning?: (message: string) => void,
  ): Promise<TodayScheduledAiTask[]> {
    const { tasks, dayState } = day;
    const seen = new Set<string>();
    const found: Array<{ task: TaskData; row: Omit<TodayScheduledAiTask, 'lastRun'> }> = [];

    for (const task of tasks) {
      if (!isAiTask(task.frontmatter)) continue;
      if (readAiTaskLink(task.frontmatter)?.enabled) continue;
      const scheduledTime = normalizeReminderTime(task.scheduledTime);
      if (!scheduledTime) continue;
      if (task.isRoutine === true && task.routineEnabled === false) continue;
      if (!this.taskLoaderService.isDueOn(task, todayKey, now)) continue;
      if (this.taskLoaderService.isTakenOffOn(task, todayKey, dayState)) continue;

      // Mirror plugin AiTaskAmbientCandidateFinder: deduplicate duplicate notes sharing the same taskId.
      const identity = task.taskId || task.filePath;
      if (seen.has(identity)) continue;
      seen.add(identity);

      const rows = rowsOfNote(day, task);
      const state: 'idle' | 'running' | 'done' = rows.some(r => r.state === 'running')
        ? 'running'
        : rows.some(r => r.state === 'done')
          ? 'done'
          : 'idle';
      // As tco ai schedule refuses it.
      if (state === 'idle' && dayState.deletedInstances.some(entry => DayStateService.hidesPluginRow(entry, task.filePath, todayKey))) continue;
      if (state === 'idle' && isRunPlace(day, task.filePath)) {
        onAiRunWarning?.(`Warning: another task ran today at the path ${displayTitle(task)} has now (${task.filePath}), and the plugin starts nothing there again today. Start it in Obsidian.`);
      }

      found.push({
        task,
        row: {
          taskId: task.taskId ?? null,
          name: task.name,
          title: displayTitle(task),
          filePath: task.filePath,
          scheduledTime,
          aiHost: aiTaskHost(task.frontmatter),
          state,
        },
      });
    }

    const { runs, warnings } = await this.lastAiRunService.lastRunsOf(found.map(({ task }) => task), 'lastRun');
    for (const warning of warnings) onAiRunWarning?.(warning);
    const scheduled = found.map(({ row }, i): TodayScheduledAiTask => ({ ...row, lastRun: runs[i] }));

    scheduled.sort((a, b) =>
      compareOptionalTime(a.scheduledTime, b.scheduledTime) ||
      a.title.localeCompare(b.title, 'ja') ||
      a.filePath.localeCompare(b.filePath, 'en'));
    return scheduled;
  }

  /**
   * One-off tasks that were on yesterday (as tco list decides the day; a duplicate's row does not count), not done
   * yesterday or today, not running, and with no open row on today's list. The log says what is done, not the list,
   * which leaves a note renamed since without its run (LEV-517).
   */
  private async buildYesterdayUnfinished(
    today: LoadedDay,
    runningRecords: RunningTaskRecord[],
    yesterdayKey: string,
    now: Date,
  ): Promise<TodayUnfinishedTask[]> {
    const yesterdayState = await this.dayStateService.loadDay(yesterdayKey);
    const notesOf = (records: TaskRecord[]): Set<string | undefined> =>
      new Set(notesOfRecords(records, today.tasks).map(note => note?.filePath));
    const doneOrOpenToday = notesOf([
      ...today.executions,
      ...today.instances.filter(row => row.state === 'idle')
        .map(({ task }) => ({ taskPath: task.filePath, taskId: task.taskId })),
    ]);
    const candidates = today.tasks.filter(task =>
      task.isRoutine !== true &&
      this.taskLoaderService.isDueOn(task, yesterdayKey, now) &&
      !this.taskLoaderService.isTakenOffOn(task, yesterdayKey, yesterdayState) &&
      !doneOrOpenToday.has(task.filePath) &&
      !runningRecords.some(run => run.taskPath === task.filePath || (Boolean(task.taskId) && run.taskId === task.taskId)));
    // Yesterday's log only says which of these are done: with none, a month of yesterday that cannot be read changes nothing.
    if (candidates.length === 0) return [];

    const doneYesterday = notesOf(await this.executionLogService.loadExecutionsForDate(yesterdayKey, { strict: true }));
    const unfinished: TodayUnfinishedTask[] = [];

    for (const task of candidates) {
      if (doneYesterday.has(task.filePath)) continue;

      unfinished.push({
        taskId: task.taskId ?? null,
        name: task.name,
        title: displayTitle(task),
        filePath: task.filePath,
        targetDate: yesterdayKey,
        scheduledTime: task.scheduledTime ?? null,
        estimatedMinutes: task.estimatedMinutes ?? null,
        project: task.project ?? null,
        isAiTask: isAiTask(task.frontmatter),
      });
    }

    unfinished.sort((a, b) =>
      compareOptionalTime(a.scheduledTime, b.scheduledTime) ||
      a.title.localeCompare(b.title, 'ja') ||
      a.filePath.localeCompare(b.filePath, 'en'));
    return unfinished;
  }
}
