import { SKILLS } from '../services/skills.js';
import { formatOutput } from '../utils/output.js';

/** One line per guide: its name, then its description. */
export function formatSkillList(indent = ''): string {
  const width = Math.max(...SKILLS.map(skill => skill.name.length));
  return SKILLS.map(skill => `${indent}${skill.name.padEnd(width)}  ${skill.description}`).join('\n');
}

/** List the guides bundled with this tco. Reads nothing: no vault, no ~/.tcorc. */
export function skillsListCommand(options: { json: boolean }): void {
  if (options.json) {
    console.log(formatOutput({ success: true, skills: SKILLS.map(({ name, description }) => ({ name, description })) }, true));
  } else {
    console.log(formatSkillList());
  }
}
