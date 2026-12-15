import type { ExternalMarker } from '../services/externalMarker.js';
import { duplicateMarkerWarnings, type MarkedTaskFound } from '../services/markedTask.js';
import { formatOutput } from '../utils/output.js';
import { displayTitle } from '../utils/taskTitle.js';

/** The keys a marked add (`--source` / `--source-id`) appends to its `--json`, whether it wrote a note or not. */
export function markerFields(marker: ExternalMarker, alreadyExists: boolean) {
  return { alreadyExists, externalSource: marker.source, externalId: marker.id };
}

/**
 * The note the add found, with its values as they are now (not the name or time this add was given), so a
 * caller sees that the item was renamed or moved since. Nothing was written.
 */
export function printFound(found: MarkedTaskFound, json: boolean): void {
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
