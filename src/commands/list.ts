import type { ServiceContainer } from '../cli.js';
import { resolveDate } from '../utils/date.js';
import { formatTaskTable, formatOutput, taskRow } from '../utils/output.js';
import { commentView, dayComments, normalizeDayComments } from '../utils/dayComments.js';
import { isAiTask } from '../utils/aiTask.js';

/** The plugin's board views (AiTaskBoardView): 'ai' shows only AI task notes, 'human' hides them, 'mixed' shows all. */
export type BoardView = 'ai' | 'human' | 'mixed';

export async function listCommand(
  services: ServiceContainer,
  dateArg?: string,
  options: { json: boolean; slot?: string; view?: BoardView } = { json: false },
): Promise<void> {
  const dateKey = resolveDate(dateArg);
  let instances = await services.taskLoaderService.loadTasksForDate(dateKey);
  const comments = normalizeDayComments((await services.dayStateService.loadDay(dateKey)).comments);

  // Filter by slot if specified
  if (options.slot) {
    instances = instances.filter(i => i.slotKey === options.slot);
  }
  const view = options.view ?? 'mixed';
  if (view !== 'mixed') {
    instances = instances.filter(i => isAiTask(i.task.frontmatter) === (view === 'ai'));
  }

  if (options.json) {
    const output = instances.map(i => taskRow(i, comments));
    console.log(formatOutput({
      date: dateKey, tasks: output, count: output.length, dayComments: dayComments(comments).map(commentView),
    }, true));
  } else {
    console.log(formatTaskTable(instances, dateKey, comments));
  }
}
