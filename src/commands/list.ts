import type { ServiceContainer } from '../cli.js';
import { resolveDate } from '../utils/date.js';
import { formatTaskTable, formatOutput, taskRow } from '../utils/output.js';
import { commentView, dayComments, normalizeDayComments } from '../utils/dayComments.js';
import { isAiTask } from '../utils/aiTask.js';

export async function listCommand(
  services: ServiceContainer,
  dateArg?: string,
  options: { json: boolean; slot?: string; ai?: boolean; human?: boolean } = { json: false },
): Promise<void> {
  const dateKey = resolveDate(dateArg);
  let { instances } = await services.taskLoaderService.loadDay(dateKey, new Date(), { strictLog: true });
  const comments = normalizeDayComments((await services.dayStateService.loadDay(dateKey)).comments);

  // Filter by slot if specified
  if (options.slot) {
    instances = instances.filter(i => i.slotKey === options.slot);
  }
  // The plugin's board views (matchesAiTaskBoardView): ai shows only AI task notes, human hides them.
  if (options.ai || options.human) {
    instances = instances.filter(i => isAiTask(i.task.frontmatter) === (options.ai === true));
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
