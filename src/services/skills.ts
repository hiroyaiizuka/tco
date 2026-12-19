import tcoGuide from '../../skills/tco.md';
import goalsGuide from '../../skills/goals.md';
import calendarGuide from '../../skills/calendar.md';
import importGuide from '../../skills/import.md';
import { TCO_VERSION } from '../utils/version.js';

/**
 * A guide for AI agents on using tco. The Markdown is built into dist/tco.js
 * (esbuild's text loader), so the guide always matches the commands of the
 * tco that prints it, and nothing is read from disk at run time.
 */
export interface Skill {
  name: string;
  version: string;
  /** The first line under the guide's `# ` title. */
  description: string;
  /** The guide as `tco skills get` prints it: the version marker line, then the Markdown. */
  body: string;
}

/** The first line of every guide, so a saved copy tells which tco it came from. */
export function skillMarker(name: string, version: string): string {
  return `<!-- tco-skill ${name} ${version} -->`;
}

/** The first non-empty line under the `# ` title; empty when there is no title. */
function descriptionOf(markdown: string): string {
  const lines = markdown.split('\n');
  const title = lines.findIndex(line => line.startsWith('# '));
  if (title === -1) return '';
  return lines.slice(title + 1).find(line => line.trim() !== '')?.trim() ?? '';
}

function skill(name: string, markdown: string): Skill {
  return {
    name,
    version: TCO_VERSION,
    description: descriptionOf(markdown),
    body: `${skillMarker(name, TCO_VERSION)}\n${markdown.trimEnd()}`,
  };
}

export const SKILLS: readonly Skill[] = [
  skill('tco', tcoGuide),
  skill('goals', goalsGuide),
  skill('calendar', calendarGuide),
  skill('import', importGuide),
];

export function findSkill(name: string): Skill | undefined {
  return SKILLS.find(s => s.name === name);
}
