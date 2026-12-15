import { Command, CommanderError, Option } from 'commander';
import { ConfigService } from './services/ConfigService.js';
import { VaultService } from './services/VaultService.js';
import { PlannedVaultService } from './services/PlannedVaultService.js';
import type { WritePlan } from './utils/writePlan.js';
import { SettingsService } from './services/SettingsService.js';
import { PathService } from './services/PathService.js';
import { FrontmatterService } from './services/FrontmatterService.js';
import { DayStateService } from './services/DayStateService.js';
import { TaskLoaderService } from './services/TaskLoaderService.js';
import { TaskMutationService } from './services/TaskMutationService.js';
import { SectionConfigService } from './services/SectionConfigService.js';
import { RunningTaskService } from './services/RunningTaskService.js';
import { ExecutionLogService } from './services/ExecutionLogService.js';
import { TaskExecutionService } from './services/TaskExecutionService.js';
import { CommentService } from './services/CommentService.js';
import { PastDayStart } from './services/pastDayStart.js';
import { ProjectNoteSyncService } from './services/ProjectNoteSyncService.js';
import { TaskDuplicateService } from './services/TaskDuplicateService.js';
import { TaskResetService } from './services/TaskResetService.js';
import { TaskRestoreService } from './services/TaskRestoreService.js';
import { TaskEditService } from './services/TaskEditService.js';
import type { TaskActionToken } from './services/taskActionInput.js';
import { AiScheduleService } from './services/AiScheduleService.js';
import { AiRunLogService } from './services/AiRunLogService.js';
import { AiLinkService } from './services/AiLinkService.js';
import { PlannedUriDispatchService, UriDispatchService } from './services/UriDispatchService.js';
import { AiControlService } from './services/AiControlService.js';
import { GoalService } from './services/GoalService.js';
import { GoalCreateService } from './services/GoalCreateService.js';
import { GoalEditService } from './services/GoalEditService.js';
import { GoalLogService } from './services/GoalLogService.js';
import { ProjectService } from './services/ProjectService.js';
import { ProjectCreateService } from './services/ProjectCreateService.js';
import { ProjectEditService } from './services/ProjectEditService.js';
import { TaskContextService } from './services/TaskContextService.js';
import { TalkService } from './services/TalkService.js';
import { TodayService } from './services/TodayService.js';
import { initCommand } from './commands/init.js';
import { todayCommand } from './commands/today.js';
import { listCommand } from './commands/list.js';
import { showCommand } from './commands/show.js';
import { logCommand } from './commands/log.js';
import { addCommand, type AddOptions } from './commands/add.js';
import { moveCommand } from './commands/move.js';
import { deleteCommand } from './commands/delete.js';
import { routinizeCommand } from './commands/routinize.js';
import { remindCommand } from './commands/remind.js';
import { startCommand } from './commands/start.js';
import { stopCommand } from './commands/stop.js';
import { commentCommand } from './commands/comment.js';
import { reviewCommand } from './commands/review.js';
import { duplicateCommand } from './commands/duplicate.js';
import { resetCommand } from './commands/reset.js';
import { restoreCommand } from './commands/restore.js';
import { doctorCommand } from './commands/doctor.js';
import { runWriting, writeModeOf, type WriteMode } from './utils/writeGuard.js';
import { TCO_VERSION } from './utils/version.js';
import { editCommand, type EditOptions } from './commands/edit.js';
import { aiScheduleCommand } from './commands/aiSchedule.js';
import { aiLogsCommand } from './commands/aiLogs.js';
import { AI_SCHEDULE_NOTE, AI_SCHEDULE_ROUTINE_ONLY_TODAY } from './utils/aiTask.js';
import { aiLinkCommand } from './commands/aiLink.js';
import { aiUnlinkCommand } from './commands/aiUnlink.js';
import { aiStartCommand } from './commands/aiStart.js';
import { aiStopCommand } from './commands/aiStop.js';
import { aiCloseCommand } from './commands/aiClose.js';
import { goalAddCommand } from './commands/goalAdd.js';
import { goalEditCommand, type GoalEditOptions } from './commands/goalEdit.js';
import { goalLogCommand } from './commands/goalLog.js';
import { goalListCommand } from './commands/goalList.js';
import { goalTreeCommand } from './commands/goalTree.js';
import { goalShowCommand } from './commands/goalShow.js';
import { goalTalkCommand } from './commands/goalTalk.js';
import { projectAddCommand } from './commands/projectAdd.js';
import { projectEditCommand, type ProjectEditOptions } from './commands/projectEdit.js';
import { projectListCommand } from './commands/projectList.js';
import { projectShowCommand } from './commands/projectShow.js';
import { projectTalkCommand } from './commands/projectTalk.js';
import { contextCommand } from './commands/context.js';
import { skillsListCommand } from './commands/skillsList.js';
import { skillsGetCommand } from './commands/skillsGet.js';
import { parseStrictInteger } from './utils/number.js';
import { parseInstanceIdOption } from './utils/id.js';
import { formatCliFatalError, isJsonModeFromArgv, missingSubcommandMessage } from './utils/cli-error.js';
import { classifyError, CliExit, TcoError } from './utils/tcoError.js';

export interface ServiceContainer {
  configService: ConfigService;
  vault: VaultService;
  settingsService: SettingsService;
  pathService: PathService;
  frontmatterService: FrontmatterService;
  dayStateService: DayStateService;
  taskLoaderService: TaskLoaderService;
  taskMutationService: TaskMutationService;
  runningTaskService: RunningTaskService;
  executionLogService: ExecutionLogService;
  taskExecutionService: TaskExecutionService;
  commentService: CommentService;
  projectNoteSyncService: ProjectNoteSyncService;
  taskDuplicateService: TaskDuplicateService;
  taskResetService: TaskResetService;
  taskRestoreService: TaskRestoreService;
  taskEditService: TaskEditService;
  aiRunLogService: AiRunLogService;
  aiScheduleService: AiScheduleService;
  aiLinkService: AiLinkService;
  uriDispatchService: UriDispatchService;
  aiControlService: AiControlService;
  goalService: GoalService;
  goalCreateService: GoalCreateService;
  goalEditService: GoalEditService;
  goalLogService: GoalLogService;
  projectService: ProjectService;
  projectCreateService: ProjectCreateService;
  projectEditService: ProjectEditService;
  taskContextService: TaskContextService;
  talkService: TalkService;
  todayService: TodayService;
}

/** With a plan, every write to the vault and ~/.tcorc is recorded in it instead of made. */
export async function createServices(vaultPath: string, plan: WritePlan | null = null): Promise<ServiceContainer> {
  const configService = new ConfigService(plan);
  const vault = plan ? new PlannedVaultService(vaultPath, plan) : new VaultService(vaultPath);
  const settingsService = new SettingsService(vault);
  await settingsService.loadSettings();
  const pathService = new PathService(settingsService.getSettings(), vault);
  const frontmatterService = new FrontmatterService(vault);
  const dayStateService = new DayStateService(vault, pathService);
  const runningTaskService = new RunningTaskService(vault, pathService);
  // Reading the list never issues a device id; a broken ~/.tcorc only hides tco's unfolded inbox lines.
  const executionLogService = new ExecutionLogService(vault, pathService, () => configService.loadDeviceId().catch(() => null));
  const taskLoaderService = new TaskLoaderService(
    vault, pathService, frontmatterService, dayStateService, settingsService, executionLogService, runningTaskService,
  );
  const taskMutationService = new TaskMutationService(vault, pathService, frontmatterService, dayStateService);
  const sectionConfig = new SectionConfigService(settingsService.getSettings().customSections);
  const projectNoteSyncService = new ProjectNoteSyncService(vault, frontmatterService);
  const taskExecutionService = new TaskExecutionService(
    configService,
    taskLoaderService,
    taskMutationService,
    frontmatterService,
    runningTaskService,
    executionLogService,
    dayStateService,
    sectionConfig,
    projectNoteSyncService,
    new PastDayStart(vault, taskLoaderService, runningTaskService, dayStateService),
  );
  const commentService = new CommentService(
    configService,
    dayStateService,
    executionLogService,
    taskExecutionService,
    taskMutationService,
    taskLoaderService,
    frontmatterService,
    projectNoteSyncService,
  );
  const taskDuplicateService = new TaskDuplicateService(taskLoaderService, dayStateService, taskMutationService, sectionConfig);
  const taskResetService = new TaskResetService(
    configService, taskLoaderService, runningTaskService, executionLogService, dayStateService,
  );
  const taskRestoreService = new TaskRestoreService(taskMutationService, dayStateService);
  const goalService = new GoalService(vault, pathService, frontmatterService, settingsService);
  const taskEditService = new TaskEditService(vault, taskMutationService, runningTaskService, goalService);
  const projectService = new ProjectService(vault, pathService, frontmatterService, settingsService, goalService);
  const projectEditService = new ProjectEditService(vault, pathService, frontmatterService, projectService);

  const aiRunLogService = new AiRunLogService(vault, pathService, frontmatterService);
  const uriDispatchService = plan ? new PlannedUriDispatchService(plan) : new UriDispatchService();
  const aiControlService = new AiControlService(vault, pathService, taskMutationService, uriDispatchService);

  return {
    configService,
    vault,
    settingsService,
    pathService,
    frontmatterService,
    dayStateService,
    taskLoaderService,
    taskMutationService,
    runningTaskService,
    executionLogService,
    taskExecutionService,
    commentService,
    projectNoteSyncService,
    taskDuplicateService,
    taskResetService,
    taskRestoreService,
    taskEditService,
    aiRunLogService,
    aiScheduleService: new AiScheduleService(vault, taskLoaderService),
    aiLinkService: new AiLinkService(vault, pathService),
    uriDispatchService,
    aiControlService,
    goalService,
    goalCreateService: new GoalCreateService(vault, goalService),
    goalEditService: new GoalEditService(vault, goalService),
    goalLogService: new GoalLogService(vault, goalService, taskMutationService),
    projectService,
    projectCreateService: new ProjectCreateService(vault, pathService, settingsService, goalService),
    projectEditService,
    taskContextService: new TaskContextService(vault, settingsService, taskMutationService, goalService, projectService),
    talkService: new TalkService(vault, pathService, goalService, projectService, projectEditService),
    todayService: new TodayService(
      vault, taskLoaderService, dayStateService, executionLogService, runningTaskService, aiRunLogService, goalService, projectService,
    ),
  };
}

interface GlobalOptions {
  vault?: string;
  json: boolean;
  dryRun: boolean;
}

async function resolveVault(opts: GlobalOptions): Promise<string> {
  const configService = new ConfigService();
  return configService.validateObsidianVaultPath(await configService.resolveVaultPath(opts.vault));
}

type ServicesFn = (services: ServiceContainer, options: { json: boolean }) => Promise<void>;

async function runWithServices(program: Command, mode: WriteMode, fn: ServicesFn): Promise<void> {
  const opts = program.opts<GlobalOptions>();
  await runWriting(mode, opts.json, async plan => fn(await createServices(await resolveVault(opts), plan), { json: opts.json }));
}

/**
 * Services for a command that only reads; its output is as usual. Under
 * --dry-run or TCO_READONLY they are the planned ones all the same, so a read
 * path that starts writing is refused there instead of let through.
 */
async function withServices(program: Command, fn: ServicesFn): Promise<void> {
  const { dryRun } = program.opts<GlobalOptions>();
  await runWithServices(program, writeModeOf(dryRun) === 'live' ? 'live' : 'read-only-command', fn);
}

/** Run a command that writes, under --dry-run / TCO_READONLY when set (utils/writeGuard.ts). */
async function withWrites(program: Command, fn: (plan: WritePlan | null, options: { json: boolean }) => Promise<void>): Promise<void> {
  const opts = program.opts<GlobalOptions>();
  await runWriting(writeModeOf(opts.dryRun), opts.json, plan => fn(plan, { json: opts.json }));
}

/** Services for a command that writes; see withWrites. */
async function withWritingServices(program: Command, fn: ServicesFn): Promise<void> {
  await runWithServices(program, writeModeOf(program.opts<GlobalOptions>().dryRun), fn);
}

function normalizeCommanderErrorMessage(message: string): string {
  return message.replace(/^error:\s*/i, '');
}

function applyExitOverrideRecursively(command: Command): void {
  command.exitOverride();
  for (const subcommand of command.commands) {
    applyExitOverrideRecursively(subcommand);
  }
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name('tco')
    .description('TaskChute for Obsidian CLI - AI agent-friendly task management')
    .version(TCO_VERSION)
    .option('--vault <path>', 'Path to Obsidian vault')
    .option('--json', 'Output as JSON', false)
    .option('--dry-run', 'Read everything, write nothing, and list the writes a command would make', false);

  // tco init
  program
    .command('init')
    .description('Initialize tco with vault path')
    .argument('[vaultPath]', 'Path to Obsidian vault')
    .action(async (vaultPath?: string) => {
      await withWrites(program, (plan, options) => initCommand(vaultPath, options, new ConfigService(plan)));
    });

  // tco doctor
  program
    .command('doctor')
    .description('Show which vault, plugin folders and log files tco would use, and what looks wrong (reads only)')
    .option('--skill-file <path>', 'Check the tco-skill version marker in a skill or instruction file')
    .action(async (cmdOpts: { skillFile?: string }) => {
      const opts = program.opts<GlobalOptions>();
      await doctorCommand({ json: opts.json, vault: opts.vault, skillFile: cmdOpts.skillFile });
    });

  // tco today
  program
    .command('today')
    .description('Show today\'s overview: tasks grouped by effective goal and project, goal success lines, running timers, scheduled AI tasks, and yesterday\'s unfinished tasks (reads only)')
    .action(async () => {
      await withServices(program, async (services, { json }) => {
        await todayCommand(services, { json });
      });
    });

  // tco list [date]
  program
    .command('list')
    .description('List tasks for a date')
    .argument('[date]', 'Date (YYYY-MM-DD, "today", "tomorrow", "yesterday")')
    .option('--slot <key>', 'Filter by slot key')
    .addOption(new Option('--ai', 'Only AI tasks (ai_task: true), as the plugin\'s AI board view').conflicts('human'))
    .addOption(new Option('--human', 'Only tasks that are not AI tasks, as the plugin\'s human board view'))
    .action(async (date: string | undefined, cmdOpts: { slot?: string; ai?: boolean; human?: boolean }) => {
      await withServices(program, async (services, { json }) => {
        await listCommand(services, date, { json, ...cmdOpts });
      });
    });

  // tco show <taskId>
  program
    .command('show')
    .description('Show one task: its note, routine rule, and rows on a date (reads only)')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--date <date>', 'Date to show the task\'s rows for (default: today)')
    .action(async (taskId: string, cmdOpts: { date?: string }) => {
      await withServices(program, async (services, { json }) => {
        await showCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco context <taskId>
  program
    .command('context')
    .description('Show what one task is for: its goal path, project, AI instructions and recipe. --format prompt prints ' +
      'the goal path and project instructions the plugin puts ahead of an AI task\'s request when it runs it, in ' +
      'Japanese as the plugin writes them when Obsidian is in Japanese, without the progress request it adds when ' +
      'the run has no recipe (reads only)')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--format <format>', 'prompt: print only that text (not with --json)')
    .action(async (taskId: string, cmdOpts: { format?: string }) => {
      await withServices(program, async (services, { json }) => {
        await contextCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco log [date] | tco log --month YYYY-MM
  program
    .command('log')
    .description('Show the executions and summary of a day, or with --month each day of a month (reads only)')
    .argument('[date]', 'Date (YYYY-MM-DD, "today", "yesterday"; default: today)')
    .option('--month <YYYY-MM>', 'Show the daily summaries of a month and their total')
    .action(async (date: string | undefined, cmdOpts: { month?: string }) => {
      await withServices(program, async (services, { json }) => {
        await logCommand(services, date, { json, month: cmdOpts.month });
      });
    });

  // tco add <name>
  const addActionTokens: TaskActionToken[] = [];
  const collectToken = (target: TaskActionToken[], kind: TaskActionToken['kind']) =>
    (value: string, prev: string[] = []): string[] => {
      target.push({ kind, value });
      return [...prev, value];
    };
  const add = program
    .command('add')
    .description('Add a new task')
    .argument('<name>', 'Task name')
    .option('--date <date>', 'Target date (default: today)')
    .option('--time <time>', 'Scheduled time (HH:mm)')
    .option('--estimate <minutes>', 'Estimated minutes', parseStrictInteger)
    .option('--project <name>', 'Project name')
    .option('--goal <goal>', 'Link the task to a goal, named by its note\'s vault path, note name or display name ' +
    '(as in tco goal show, not a [[link]]). Writes goal: "[[…]]" as the plugin does. Needs the goal feature on')
    .option('--parent <taskId>', 'Parent task selector: tc-task-<id>, "running", or "title:<name>". ' +
    'Writes parent_task: "[[…]]" and, when neither --project nor --goal is given, inherits the parent\'s project/goal')
    .option('--remind <minutes>', 'Set reminder N minutes before --time', parseStrictInteger)
    .option('--ai', 'Make it an AI task (ai_task: true) as the plugin\'s add-task modal writes it; ' +
    'tco only writes the note, TaskChute in Obsidian runs it')
    .option('--host <host>', 'AI task: the AI CLI to run, claude, codex, cursor or antigravity (default: claude)')
    .option('--prompt <text>', 'AI task: the prompt')
    .option('--prompt-file <path>', 'AI task: the prompt from a file ("-" reads stdin)')
    .option('--args <text>', 'AI task: extra CLI arguments as one shell-like string, written as a list')
    .option('--cwd <path>', 'AI task: the folder to run in (a relative one is read against the vault)')
    .option('--recipe <path>', 'AI task: a recipe note in the plugin\'s recipe folder (TaskChute/Recipes), by its vault path or [[vault path]]')
    .option('--source <source>', 'Where the task comes from outside TaskChute, e.g. gcal (with --source-id): lowercase letters, ' +
    'digits and "-". Written as external_source')
    .option('--source-id <id>', 'The item\'s id in that source (up to 1024 Unicode code points), written as external_id exactly as given. ' +
    'With it, the task name must be visible (not empty, not starting with "."). One task per item per day: ' +
    'when a task with the same --source and --source-id is already on the day, that task is returned and its note is left ' +
    'as it is (alreadyExists: true; found at the first look or under --dry-run, nothing is made at all, and found after ' +
    'another tco added it meanwhile, a lock file is made and removed in the task folder); on another day a new task is ' +
    'added and the other day\'s is left as it is')
    .option('--action-url <url>', 'Start action (⚡): open a URL when the task starts (repeatable)', collectToken(addActionTokens, 'url'))
    .option('--open-in <target>', 'Start action: where --action-url opens, "obsidian" (default) or "browser" (repeatable)', collectToken(addActionTokens, 'open-in'))
    .option('--action-ai <taskId>', 'Start action (⚡): start an existing AI task (tc-task-<id>, "running", or "title:<name>") when the task starts (repeatable)', collectToken(addActionTokens, 'ai'));
  const addGiven = new Set<string>();
  for (const option of add.options) add.on(`option:${option.name()}`, () => addGiven.add(option.name()));
  add.action(async (name: string, cmdOpts: Record<string, unknown>) => {
    const picked: Record<string, unknown> = {};
    for (const option of add.options) {
      if (addGiven.has(option.name())) {
        const attr = option.attributeName();
        picked[attr] = cmdOpts[attr];
      }
    }
    const actionTokens = addActionTokens.splice(0);
    await withWritingServices(program, async (services, { json }) => {
      await addCommand(services, name, {
        json,
        ...(picked as Omit<AddOptions, 'json' | 'actionTokens'>),
        actionTokens,
      });
    });
  });

  // tco move <taskId>
  program
    .command('move')
    .description('Move a task to a different date or slot')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--date <date>', 'New target date (YYYY-MM-DD)')
    .option('--slot <key>', 'New slot key')
    .option('--from <date>', 'Source date for the move (default: today)')
    .action(async (taskId: string, cmdOpts: { date?: string; slot?: string; from?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await moveCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco delete <taskId>
  program
    .command('delete')
    .description('Delete a task')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--permanent', 'Permanently delete the task', false)
    .option('--date <date>', 'Date for the deletion (default: today)')
    .action(async (taskId: string, cmdOpts: { permanent: boolean; date?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await deleteCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco routinize <taskId>
  program
    .command('routinize')
    .description('Convert a task to a routine')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--type <type>', 'Routine type (daily, weekly, monthly, monthly_date)', 'daily')
    .option('--interval <n>', 'Interval between occurrences', parseStrictInteger, 1)
    .option('--weekday <n>', 'Weekday (0=Sun, 6=Sat)')
    .option('--week <n>', 'Week of month (1-5 or "last")')
    .option('--monthday <n>', 'Day of month (1-31 or "last")')
    .option('--start <date>', 'Routine start date')
    .option('--end <date>', 'Routine end date')
    .action(async (taskId: string, cmdOpts: {
      type: string; interval: number; weekday?: string; week?: string;
      monthday?: string; start?: string; end?: string;
    }) => {
      await withWritingServices(program, async (services, { json }) => {
        await routinizeCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco remind <taskId>
  program
    .command('remind')
    .description('Set or clear a reminder for a task')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--time <time>', 'Reminder time (HH:mm)')
    .option('--clear', 'Clear the reminder', false)
    .action(async (taskId: string, cmdOpts: { time?: string; clear: boolean }) => {
      await withWritingServices(program, async (services, { json }) => {
        await remindCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco start <taskId>
  program
    .command('start')
    .description('Start a task (records a running timer the plugin shows)')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--date <date>', 'Date the task is listed on (default: today; a past date moves it to today)')
    .option('--instance <instanceId>', 'Row to start, such as a duplicate (default: the task\'s own row)', parseInstanceIdOption)
    .option('--timer-only', 'Start only the timer of an AI task (ai_task: true); the AI itself runs from Obsidian\'s ▶', false)
    .action(async (taskId: string, cmdOpts: { date?: string; instance?: string; timerOnly: boolean }) => {
      await withWritingServices(program, async (services, { json }) => {
        await startCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco stop <taskId>
  program
    .command('stop')
    .description('Stop a running task and log the execution')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--date <date>', 'Date the timer runs on (default: today)')
    .option('--instance <instanceId>', 'Timer to stop, such as a duplicate\'s (default: the task\'s own)', parseInstanceIdOption)
    .option('--comment <text>', 'Comment on the execution (as the plugin\'s "Leave a comment")')
    .option('--focus <0-5>', 'Focus level, 0-5')
    .option('--energy <0-5>', 'Energy level, 0-5')
    .action(async (taskId: string, cmdOpts: {
      date?: string; instance?: string; comment?: string; focus?: string; energy?: string;
    }) => {
      await withWritingServices(program, async (services, { json }) => {
        await stopCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco comment <taskId> <text> | tco comment --day <text>
  program
    .command('comment')
    .description('Comment on a running task, or with --day on the day')
    .argument('[taskId]', 'Running task selector: tc-task-<id>, "running", or "title:<name>"')
    .argument('[text...]', 'Comment text (words are joined with spaces)')
    .option('--day <text>', 'Comment on the day instead of a task (the plugin\'s "Today\'s comments")')
    .option('--date <date>', 'Date the timer runs on, or the day for --day (default: today)')
    .option('--instance <instanceId>', 'Running row to comment on, such as a duplicate (default: the task\'s own)', parseInstanceIdOption)
    .action(async (taskId: string | undefined, words: string[], cmdOpts: { day?: string; date?: string; instance?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await commentCommand(services, taskId, words, { json, ...cmdOpts });
      });
    });

  // tco review <taskId>
  program
    .command('review')
    .description('Leave a comment and focus/energy levels on a finished execution')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--date <date>', 'Date the task ran (default: today)')
    .option('--instance <instanceId>', 'Execution to review (default: the one that stopped last)', parseInstanceIdOption)
    .option('--comment <text>', 'Comment on the execution')
    .option('--focus <0-5>', 'Focus level, 0-5')
    .option('--energy <0-5>', 'Energy level, 0-5')
    .action(async (taskId: string, cmdOpts: {
      date?: string; instance?: string; comment?: string; focus?: string; energy?: string;
    }) => {
      await withWritingServices(program, async (services, { json }) => {
        await reviewCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco duplicate <taskId>
  program
    .command('duplicate')
    .description('Add one more instance of a task on a day (as the plugin\'s "Duplicate selected task")')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--date <date>', 'Date the task is listed on (default: today)')
    .option('--time <HH:mm>', 'Scheduled time of the duplicate (default: the task\'s)')
    .option('--slot <key>', 'Slot of the duplicate (default: the task\'s, or --time\'s)')
    .action(async (taskId: string, cmdOpts: { date?: string; time?: string; slot?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await duplicateCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco reset <taskId>
  program
    .command('reset')
    .description('Put a running or done task back to idle (as the plugin\'s "Reset selected task")')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--date <date>', 'Date the task is listed on (default: today)')
    .option('--instance <instanceId>', 'Instance to reset, when the task ran more than once that day', parseInstanceIdOption)
    .action(async (taskId: string, cmdOpts: { date?: string; instance?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await resetCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco restore <taskId>
  program
    .command('restore')
    .description('Bring back a task deleted from a day (not a permanent deletion)')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--date <date>', 'Date it was deleted from (default: today)')
    .action(async (taskId: string, cmdOpts: { date?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await restoreCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco edit <taskId>
  const editActionTokens: TaskActionToken[] = [];
  const edit = program
    .command('edit')
    .description('Edit a task note: display title, scheduled time, estimate, project, goal, body. ' +
      'The display name is the frontmatter title; the file name does not change (renaming is not supported yet). ' +
      'With --parent/--no-parent, the parent task (subtask). ' +
      'With --action-url, --open-in, --action-ai and --no-action, the start actions (task_actions). ' +
      'With --ai/--no-ai, --host, --args, --cwd and --prompt, the settings of an AI task')
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--title <text>', 'Display name (frontmatter title)')
    .option('--time <HH:mm>', 'Scheduled time')
    .option('--no-time', 'Remove the scheduled time (the reminder stays, as in the plugin)')
    .option('--estimate <minutes>', 'Estimated minutes (a positive integer)')
    .option('--no-estimate', 'Remove the estimate')
    .option('--project <name>', 'Project name')
    .option('--no-project', 'Remove the project')
    .option('--goal <goal>', 'Link the task to a goal of its own, named by its note\'s vault path, note name or ' +
    'display name (as in tco goal show, not a [[link]]). Writes goal: "[[…]]" as the plugin does. Needs the goal feature on')
    .option('--no-goal', 'Remove the task\'s own goal (it then inherits its project\'s goal, if any). ' +
    'Needs the goal feature on')
    .option('--parent <taskId>', 'Set parent task (tc-task-<id>, "running", or "title:<name>"); refuses self and cycles')
    .option('--no-parent', 'Remove parent_task (make this a top-level task)')
    .option('--body <text>', 'Replace the whole body (everything after the frontmatter)')
    .option('--body-file <path>', 'Replace the whole body with a file\'s text ("-" reads stdin)')
    .option('--ai', 'Make a human task an AI task (ai_task: true, ai_task_host, and a Prompt section when the body has none), ' +
    'as the plugin\'s "Change task type" writes it; tco only writes the note, TaskChute in Obsidian runs it')
    .option('--no-ai', 'Make an AI task a human task again: removes ai_task, ai_task_host, ai_task_args, ai_task_cwd and obsidian_sync; ' +
    'the body, its Prompt section included, stays')
    .option('--host <host>', 'AI task: the AI CLI to run, claude, codex, cursor or antigravity')
    .option('--args <text>', 'AI task: extra CLI arguments as one shell-like string, written as a list (\'\' removes them)')
    .option('--cwd <path>', 'AI task: the folder to run in, a relative one read against the vault (\'\' removes it)')
    .option('--prompt <text>', 'AI task: the prompt, written between the Prompt section\'s markers (\'\' clears it)')
    .option('--prompt-file <path>', 'AI task: the prompt from a file ("-" reads stdin)')
    .option('--action-url <url>', 'Start action (⚡): replace task_actions with URL action(s) (repeatable)', collectToken(editActionTokens, 'url'))
    .option('--open-in <target>', 'Start action: where --action-url opens, "obsidian" (default) or "browser" (repeatable)', collectToken(editActionTokens, 'open-in'))
    .option('--action-ai <taskId>', 'Start action (⚡): start an existing AI task (tc-task-<id>, "running", or "title:<name>") (repeatable)', collectToken(editActionTokens, 'ai'))
    .option('--no-action', 'Remove all start actions (task_actions)');
  // --time and --no-time share one value, so the last one would win silently; record each flag given to refuse both.
  const given = new Set<string>();
  const goalTalkGiven = new Set<string>();
  const projectTalkGiven = new Set<string>();
  for (const option of edit.options) edit.on(`option:${option.name()}`, () => given.add(option.name()));
  program.hook('preSubcommand', () => {
    addActionTokens.length = 0;
    addGiven.clear();
    editActionTokens.length = 0;
    given.clear();
    goalTalkGiven.clear();
    projectTalkGiven.clear();
  });
  edit.action(async (
    taskId: string,
    cmdOpts: Omit<EditOptions, 'json' | 'given' | 'help' | 'noAction' | 'noParent' | 'actionTokens' | 'parent'> & {
      action?: boolean;
      parent?: string | boolean;
    },
  ) => {
    const { parent: rawParent, ...withoutParent } = cmdOpts;
    const restOpts = { ...withoutParent };
    delete restOpts.action;
    const parentOpt = given.has('parent') && typeof rawParent === 'string' ? rawParent : undefined;
    const actionTokens = editActionTokens.splice(0);
    await withWritingServices(program, async (services, { json }) => {
      await editCommand(services, taskId, {
        json,
        ...restOpts,
        ...(parentOpt !== undefined ? { parent: parentOpt } : {}),
        noParent: given.has('no-parent'),
        noAction: given.has('no-action'),
        actionTokens,
        given,
        help: edit.helpInformation(),
      });
    });
  });

  // tco ai <subcommand>: AI tasks. tco writes and reads their data; the plugin runs them.
  const ai = program
    .command('ai')
    .description('AI tasks (ai_task: true): tco writes and reads their data, TaskChute in Obsidian runs them');

  // tco ai schedule <taskId>
  ai
    .command('schedule')
    .description(`Schedule an AI task for today at a time, for the plugin's automatic run. ${AI_SCHEDULE_NOTE} ` +
      `A routine needs --at: the time becomes its time on every day it is due. ${AI_SCHEDULE_ROUTINE_ONLY_TODAY}`)
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--at <HH:mm>', 'Time to run it today (default: now; required for a routine)')
    .action(async (taskId: string, cmdOpts: { at?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await aiScheduleCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco ai logs [--task <taskId>] [--date <date> | --month <YYYY-MM>] [--limit <n>]
  ai
    .command('logs')
    .description('List the AI run logs the plugin wrote (TaskChute/AI/Logs), newest first, for a month or a day, ' +
      'with their totals (reads only)')
    .option('--task <taskId>', 'Only the runs of this task (tc-task-<id>, "running", or "title:<name>"), in the month read')
    .option('--date <date>', 'Only the runs that started on this day (YYYY-MM-DD, "today", "yesterday")')
    .option('--month <YYYY-MM>', 'The month to list (default: this month)')
    .option('--limit <n>', `How many runs to list (default: 50)`)
    .action(async (cmdOpts: { task?: string; date?: string; month?: string; limit?: string }) => {
      await withServices(program, async (services, { json }) => {
        await aiLogsCommand(services, { json, ...cmdOpts });
      });
    });

  // tco ai link <aiTaskId> --to <text>
  ai
    .command('link')
    .description('Link an AI routine to a human task by its display name (obsidian_sync): the plugin starts the AI ' +
      'when that task starts and keeps the two in step. A linked note is left out of the plugin\'s automatic run')
    .argument('<aiTaskId>', 'AI task selector: tc-task-<id>, "running", or "title:<name>"')
    .requiredOption('--to <text>', 'Display name of the human task (its title, else its file name)')
    .option('--match <type>', 'exact (the whole name, case-sensitive; the default) or contains (the name holds the text)')
    .action(async (taskId: string, cmdOpts: { to: string; match?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await aiLinkCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco ai unlink <aiTaskId>
  ai
    .command('unlink')
    .description('Remove an AI task\'s link to a human task (obsidian_sync); nothing changes when it has none')
    .argument('<aiTaskId>', 'AI task selector: tc-task-<id>, "running", or "title:<name>"')
    .action(async (taskId: string) => {
      await withWritingServices(program, async (services, { json }) => {
        await aiUnlinkCommand(services, taskId, { json });
      });
    });

  // tco ai start <taskId>
  ai
    .command('start')
    .description('Start an AI task right now in the running Obsidian via obsidian://taskchute (requires Obsidian open with Pro enabled)')
    .argument('<taskId>', 'AI task selector: tc-task-<id>, "running", or "title:<name>"')
    .action(async (taskId: string) => {
      await withWritingServices(program, async (services, { json }) => {
        await aiStartCommand(services, taskId, { json });
      });
    });

  // tco ai stop [taskId] [--run <runId>] [--timer]
  const aiStop = ai
    .command('stop')
    .description('Stop a running AI task in Obsidian (AI process only by default; pass --timer to also stop the TaskChute timer)')
    .argument('[taskId]', 'AI task selector: tc-task-<id>, "running", or "title:<name>" (mutually exclusive with --run)')
    .option('--run <runId>', 'Specific AI runId to stop (mutually exclusive with <taskId>)')
    .option('--timer', 'Also stop the TaskChute timer (as pressing ■ in Obsidian)', false);
  aiStop.action(async (taskId: string | undefined, cmdOpts: { run?: string; timer: boolean }) => {
    await withWritingServices(program, async (services, { json }) => {
      await aiStopCommand(services, taskId, { json, ...cmdOpts, help: aiStop.helpInformation() });
    });
  });

  // tco ai close [taskId] [--run <runId>] [--scope <task|all>]
  const aiClose = ai
    .command('close')
    .description('Close finished AI run tabs in Obsidian (as pressing × on finished tabs)')
    .argument('[taskId]', 'AI task selector: tc-task-<id>, "running", or "title:<name>" (mutually exclusive with --run)')
    .option('--run <runId>', 'Specific finished AI runId to close (mutually exclusive with <taskId>)')
    .option('--scope <scope>', 'When no taskId/runId is given: task (default, AI tasks only) or all (includes goal/project sessions and terminals)', 'task');
  aiClose.action(async (taskId: string | undefined, cmdOpts: { run?: string; scope?: string }) => {
    await withWritingServices(program, async (services, { json }) => {
      await aiCloseCommand(services, taskId, { json, ...cmdOpts, help: aiClose.helpInformation() });
    });
  });

  // tco goal <subcommand>: Goals
  const goal = program
    .command('goal')
    .description('Goals: create, edit, log, and read goal notes, their hierarchy, projects and tasks');

  // tco goal add <name>
  goal
    .command('add')
    .description('Create a goal note in goalsFolder as the plugin\'s "Create goal" dialog does (status: todo, ' +
      'standard sections), with optional parent goal, due date, purpose, and success line. Needs the goal feature on')
    .argument('<name>', 'Goal name (goalTitlePrefix is added unless already present)')
    .option('--parent <goal>', 'Parent goal, named by its vault path, note name or display name (as in tco goal show)')
    .option('--due <YYYY-MM-DD>', 'Due date (valid calendar date in YYYY-MM-DD)')
    .option('--purpose <text>', 'Initial text for the purpose section (## 目的)')
    .option('--success-line <text>', 'Initial text for the success-line section (## 達成ライン)')
    .action(async (name: string, cmdOpts: { parent?: string; due?: string; purpose?: string; successLine?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await goalAddCommand(services, name, { json, ...cmdOpts });
      });
    });

  // tco goal edit <goal>
  const goalEdit = goal
    .command('edit')
    .description('Edit a goal note: parent goal, status, due date, purpose, success line, and sibling order. ' +
      'Changes only the requested frontmatter lines and sections; file name does not change. Needs the goal feature on')
    .argument('<goal>', 'Vault path, note name, or display name (without goalTitlePrefix) of the goal')
    .option('--parent <goal>', 'Set parent goal, named by vault path, note name or display name (refuses self/descendants)')
    .option('--no-parent', 'Remove parent_goal (make this a top-level goal)')
    .option('--status <status>', 'todo, in-progress or done')
    .option('--due <YYYY-MM-DD>', 'Set due date (valid calendar date in YYYY-MM-DD)')
    .option('--no-due', 'Remove the due date')
    .option('--purpose <text>', 'Replace the purpose section (## 目的 / ## Purpose; \'\' clears it)')
    .option('--success-line <text>', 'Replace the success-line section (## 達成ライン / ## Success line; \'\' clears it)')
    .option('--order <n>', 'Position among siblings under the same parent (integer >= 1; renumbers siblings as needed)');
  const goalEditGiven = new Set<string>();
  for (const option of goalEdit.options) goalEdit.on(`option:${option.name()}`, () => goalEditGiven.add(option.name()));
  goalEdit.action(async (query: string, cmdOpts: Omit<GoalEditOptions, 'json' | 'given' | 'help'>) => {
    await withWritingServices(program, async (services, { json }) => {
      await goalEditCommand(services, query, { json, ...cmdOpts, given: goalEditGiven, help: goalEdit.helpInformation() });
    });
  });

  // tco goal log <goal> <text>
  goal
    .command('log')
    .description('Append a dated log line to the end of a goal note, matching the plugin\'s AI proposal log format ' +
      '(adds a Notes/メモ heading first if the note ends in Purpose/目的 or Success line/達成ライン). Needs the goal feature on')
    .argument('<goal>', 'Vault path, note name, or display name (without goalTitlePrefix) of the goal')
    .argument('<text>', 'Log text to append (newlines are collapsed into single spaces)')
    .option('--task <taskId>', 'Related task selector: tc-task-<id>, "running", or "title:<name>" (appends （[[wikilink]]）)')
    .action(async (query: string, text: string, cmdOpts: { task?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await goalLogCommand(services, query, text, { json, task: cmdOpts.task });
      });
    });

  // tco goal list
  goal
    .command('list')
    .description('List all goals with their parent, status, due date, order, and linked project/task counts (reads only)')
    .action(async () => {
      await withServices(program, async (services, { json }) => {
        await goalListCommand(services, { json });
      });
    });

  // tco goal tree
  goal
    .command('tree')
    .description('Show goals as a parent-child tree ordered by the plugin\'s compareGoals (reads only)')
    .action(async () => {
      await withServices(program, async (services, { json }) => {
        await goalTreeCommand(services, { json });
      });
    });

  // tco goal show <goal>
  goal
    .command('show')
    .description('Show one goal: purpose, success line, ancestors, child goals, linked projects, and tasks whose effective goal it is; --json adds the whole body (reads only)')
    .argument('<goal>', 'Vault path, note name, or display name (without goalTitlePrefix) of the goal')
    .action(async (query: string) => {
      await withServices(program, async (services, { json }) => {
        await goalShowCommand(services, query, { json });
      });
    });

  // tco goal talk <goal>
  const goalTalk = goal
    .command('talk')
    .description('Print the AI session prompt for brainstorming or advancing a goal (reads only; writes nothing)')
    .argument('<goal>', 'Vault path, note name, or display name (without goalTitlePrefix) of the goal')
    .option('--mode <mode>', 'Session mode: brainstorm (default) or advance');
  goalTalk.on('option:mode', () => goalTalkGiven.add('mode'));
  goalTalk.action(async (query: string, cmdOpts: { mode?: string }) => {
    const mode = goalTalkGiven.has('mode') ? cmdOpts.mode : undefined;
    await goalTalkCommand(fn => withServices(program, fn), query, { json: program.opts<GlobalOptions>().json, mode });
  });

  // tco project <subcommand>: Projects
  const project = program
    .command('project')
    .description('Projects: make, edit, and read project notes, their goal, AI instructions and tasks');

  // tco project add <name>
  project
    .command('add')
    .description('Make a project note as the plugin\'s project board does: in the projects folder, named with the ' +
      'title prefix, from projectTemplatePath when set. Prints the link a task\'s project uses ' +
      '(tco edit <taskId> --project <link>). Also makes the project\'s AI room as the plugin does ' +
      '(TaskChute/AI/Projects/<name>/: an empty AGENTS.md for its AI instructions, CLAUDE.md, an empty MEMORY.md, sources/). ' +
      'Writes only the note, the room and the folders they need; a failure partway removes what it made')
    .argument('<name>', 'Project name (the title prefix is added unless it is there)')
    .option('--status <status>', 'todo, in-progress or done (default: todo)')
    .option('--goal <goal>', 'Link the project to an existing goal, named by its note\'s vault path, note name or ' +
    'display name (as in tco goal show). Writes goal: "[[…]]" as the plugin does. Needs the goal feature on')
    .action(async (name: string, cmdOpts: { status?: string; goal?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await projectAddCommand(services, name, { json, ...cmdOpts });
      });
    });

  // tco project edit <project>
  const projectEdit = project
    .command('edit')
    .description('Edit a project note: status, goal, and AI instructions. ' +
      'Changes only the requested frontmatter lines; instructions go in the project\'s AI room AGENTS.md ' +
      '(creating a room or migrating an old instructions note when needed). File name does not change')
    .argument('<project>', 'Vault path, note name, or display name of the project')
    .option('--status <status>', 'todo, in-progress or done')
    .option('--goal <goal>', 'Link the project to a goal, named by its note\'s vault path, note name or ' +
    'display name (as in tco goal show). Writes goal: "[[…]]" as the plugin does. Needs the goal feature on')
    .option('--no-goal', 'Remove the project\'s goal. Needs the goal feature on')
    .option('--instructions <text>', 'Set the project\'s AI instructions in its AI room AGENTS.md (\'\' clears them)')
    .option('--instructions-file <path>', 'Set the project\'s AI instructions from a file ("-" reads stdin)');
  const projectEditGiven = new Set<string>();
  for (const option of projectEdit.options) projectEdit.on(`option:${option.name()}`, () => projectEditGiven.add(option.name()));
  projectEdit.action(async (query: string, cmdOpts: Omit<ProjectEditOptions, 'json' | 'given' | 'help'>) => {
    await withWritingServices(program, async (services, { json }) => {
      await projectEditCommand(services, query, { json, ...cmdOpts, given: projectEditGiven, help: projectEdit.helpInformation() });
    });
  });

  // tco project list
  project
    .command('list')
    .description('List the project notes with status, goal, AI instructions, linked task count, and the link a task uses (reads only)')
    .option('--status <status>', 'Only projects whose status is this value (a project without one is "todo")')
    .action(async (cmdOpts: { status?: string }) => {
      await withServices(program, async (services, { json }) => {
        await projectListCommand(services, { json, status: cmdOpts.status });
      });
    });

  // tco project show <project>
  project
    .command('show')
    .description('Show one project: its note, its goal and the goals above it, its tasks, and its AI instructions (reads only)')
    .argument('<project>', 'Vault path, note name, or display name of the project')
    .action(async (query: string) => {
      await withServices(program, async (services, { json }) => {
        await projectShowCommand(services, query, { json });
      });
    });

  // tco project talk <project>
  const projectTalk = project
    .command('talk')
    .description('Print the AI session prompt for brainstorming or advancing a project (reads only; writes nothing)')
    .argument('<project>', 'Vault path, note name, or display name of the project')
    .option('--mode <mode>', 'Session mode: brainstorm (default) or advance');
  projectTalk.on('option:mode', () => projectTalkGiven.add('mode'));
  projectTalk.action(async (query: string, cmdOpts: { mode?: string }) => {
    const mode = projectTalkGiven.has('mode') ? cmdOpts.mode : undefined;
    await projectTalkCommand(fn => withServices(program, fn), query, { json: program.opts<GlobalOptions>().json, mode });
  });

  // tco skills <subcommand>: guides bundled in this tco, read before using it. No vault.
  const skills = program
    .command('skills')
    .description('Guides for AI agents bundled with this version of tco: how to use it, its safety valves, and ' +
      'working toward goals (reads only; needs no vault)');

  // tco skills list
  skills
    .command('list')
    .description('List the bundled guides with a one-line description each')
    .action(() => {
      skillsListCommand({ json: program.opts<GlobalOptions>().json });
    });

  // tco skills get <name>
  skills
    .command('get')
    .description('Print one bundled guide, its Markdown as is; --json adds the name, tco version and description')
    .argument('<name>', 'Guide name, as tco skills list shows it')
    .action((name: string) => {
      skillsGetCommand(name, { json: program.opts<GlobalOptions>().json });
    });

  return program;
}

export async function runCli(argv: string[] = process.argv): Promise<void> {
  const program = createProgram();
  const parseArgv: readonly string[] = argv;
  const isJsonMode = isJsonModeFromArgv(parseArgv);

  program.configureOutput({
    writeOut: (str: string) => {
      if (!isJsonMode) {
        process.stdout.write(str);
      }
    },
    writeErr: (str: string) => {
      if (!isJsonMode) {
        process.stderr.write(str);
      }
    },
    outputError: (str, write) => {
      if (!isJsonMode) {
        write(str);
      }
    },
  });
  applyExitOverrideRecursively(program);

  try {
    await program.parseAsync(argv);
  } catch (err: unknown) {
    if (err instanceof CliExit) {
      process.exit(err.exitCode);
      return;
    }

    const json = isJsonModeFromArgv(argv);

    if (err instanceof CommanderError) {
      if (err.exitCode === 0) return;

      if (json) {
        const message = err.code === 'commander.help' ? missingSubcommandMessage(program, argv) : normalizeCommanderErrorMessage(err.message);
        const commanderOutput = formatCliFatalError(new TcoError('invalid_argument', message), true);
        console.log(commanderOutput);
      }
      process.exit(err.exitCode > 0 ? err.exitCode : 1);
      return;
    }

    const info = classifyError(err);
    const output = formatCliFatalError(err, json);
    if (json) {
      console.log(output);
    } else {
      console.error(output);
    }
    process.exit(info.exitCode);
  }
}

if (require.main === module) {
  void runCli();
}
