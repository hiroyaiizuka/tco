import { SKILLS, findSkill } from '../services/skills.js';
import { formatOutput } from '../utils/output.js';
import { failCommand, TcoError } from '../utils/tcoError.js';
import { formatSkillList } from './skillsList.js';

/** Print one bundled guide, its Markdown as is. Reads nothing: no vault, no ~/.tcorc. */
export function skillsGetCommand(name: string, options: { json: boolean }): void {
  const skill = findSkill(name);
  if (!skill) {
    const error = `unknown skill: ${name}`;
    failCommand(
      new TcoError('not_found', error, { details: { skills: SKILLS.map(s => s.name) } }),
      { json: options.json, humanMessage: `Error: ${error}\nSkills:\n${formatSkillList('  ')}` },
    );
    return;
  }
  if (options.json) {
    const { version, description, body } = skill;
    console.log(formatOutput({ success: true, name: skill.name, version, description, body }, true));
  } else {
    console.log(skill.body);
  }
}
