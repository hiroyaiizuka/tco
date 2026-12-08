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
