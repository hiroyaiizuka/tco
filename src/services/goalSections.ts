/**
 * The sections of a goal note an AI reads, as the TaskChute plugin's GoalPath.ts (v3.1.1) reads them.
 */

/** Heading names of the goal template's sections, in every language the plugin writes. */
export const PURPOSE_HEADINGS = ['目的', 'purpose'];
export const SUCCESS_LINE_HEADINGS = ['達成ライン', 'success line'];

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

/**
 * The text under the first heading named one of `names` (any level, case
 * ignored), up to the next heading of the same or a higher level. '' when
 * there is no such section. Matches the plugin's extractSection exactly.
 */
export function extractSection(content: string, names: readonly string[]): string {
  const lines = content.split(/\r?\n/);
  const wanted = names.map(name => name.toLowerCase());
  let level = 0;
  const body: string[] = [];
  for (const line of lines) {
    const heading = line.match(HEADING_RE);
    if (level === 0) {
      if (heading && wanted.includes(heading[2].trim().toLowerCase())) level = heading[1].length;
      continue;
    }
    if (heading && heading[1].length <= level) break;
    body.push(line);
  }
  return body.join('\n').trim();
}

/** The purpose and success line in a goal note's whole text, read as the plugin reads them. */
export function goalSections(raw: string): { purpose: string; successLine: string } {
  // Obsidian decodes a note without its byte order mark, so the plugin never sees one.
  const text = raw.replace(/^\uFEFF/, '');
  return { purpose: extractSection(text, PURPOSE_HEADINGS), successLine: extractSection(text, SUCCESS_LINE_HEADINGS) };
}

/** How many goals an AI task's goal path holds: its own goal and the ones above it. */
export const GOAL_PATH_MAX_DEPTH = 3;

/** `goal`, then its parent, grandparent, …; stops at a loop or after `max` goals (GoalPath.ts collectGoalChain). */
export function collectGoalChain<T>(goal: T, parentOf: (goal: T) => T | null, max = GOAL_PATH_MAX_DEPTH): T[] {
  const chain: T[] = [];
  let current: T | null = goal;
  while (current && chain.length < max && !chain.includes(current)) {
    chain.push(current);
    current = parentOf(current);
  }
  return chain;
}
