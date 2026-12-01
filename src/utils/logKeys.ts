/**
 * Port of the plugin's computeExecutionInstanceKey (src/utils/logKeys.ts):
 * the key that identifies one execution in the log, preferring instanceId so
 * duplicated instances of one task are not merged.
 */
export function computeExecutionInstanceKey(entry: Record<string, unknown>): string {
  const text = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  const instanceId = text(entry.instanceId);
  if (instanceId) return instanceId;

  const start = text(entry.startTime);
  const stop = text(entry.stopTime);
  const range = start && stop ? `${start}-${stop}` : null;

  const taskId = text(entry.taskId);
  if (taskId) return range ? `${taskId}::${range}` : taskId;

  const base = text(entry.taskPath) ?? text(entry.taskName) ?? text(entry.taskTitle);
  if (base) return range ? `${base}::${range}` : base;

  return range ?? JSON.stringify(entry);
}
