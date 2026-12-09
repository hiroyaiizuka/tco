import { SKILLS, findSkill } from '../services/skills.js';
import { formatOutput } from '../utils/output.js';
import { formatSkillList } from './skillsList.js';

/** Print one bundled guide, its Markdown as is. Reads nothing: no vault, no ~/.tcorc. */
export function skillsGetCommand(name: string, options: { json: boolean }): void {
  const skill = findSkill(name);
  if (!skill) {
    const error = `unknown skill: ${name}`;
    if (options.json) {
      console.log(formatOutput({ success: false, error, skills: SKILLS.map(s => s.name) }, true));
    } else {
      console.error(`Error: ${error}\nSkills:\n${formatSkillList('  ')}`);
    }
    process.exit(1);
    return;
  }
  if (options.json) {
    const { version, description, body } = skill;
    console.log(formatOutput({ success: true, name: skill.name, version, description, body }, true));
  } else {
    console.log(skill.body);
  }
}
