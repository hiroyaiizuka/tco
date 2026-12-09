import { compareGoals, compareOrder, type EffectiveGoalSource } from './goalConfig.js';
import { PURPOSE_HEADINGS, SUCCESS_LINE_HEADINGS, extractSection } from './goalSections.js';
import type { GoalLinks } from './goalLinks.js';
import { noteBody } from './FrontmatterService.js';
import { splitNote } from '../utils/noteText.js';
import type { GoalNote, GoalRef, GoalWarning } from './GoalService.js';

export interface GoalShowProject {
  path: string;
  name: string;
  status: string;
}

export interface GoalShowTask {
  taskId: string | null;
  path: string;
  name: string;
  source: EffectiveGoalSource;
  projectPath: string | null;
}

export interface GoalShowResult {
  goal: GoalNote;
  purpose: string;
  successLine: string;
  body: string;
  /** The top-level goal first, the direct parent last. */
  ancestors: GoalRef[];
  children: GoalNote[];
  projects: GoalShowProject[];
  tasks: GoalShowTask[];
  warnings: GoalWarning[];
}

export interface GoalShowInput {
  goal: GoalNote;
  /** Every goal note, with parents as the goal tree resolves them (a loop already cut). */
  goals: readonly GoalNote[];
  warnings: readonly GoalWarning[];
  links: GoalLinks;
  /** The goal note's whole text, frontmatter included, as the plugin reads its sections. */
  raw: string;
}

const SOURCE_RANK: Record<EffectiveGoalSource, number> = { task: 0, project: 1 };

/** The text after the frontmatter, split without parsing the YAML, so a goal with broken frontmatter still shows. */
function bodyOf(raw: string): string {
  try {
    return noteBody(splitNote(raw).body);
  } catch {
    return noteBody(raw);
  }
}

/** `goal`'s parent, grandparent, … up to its top-level goal, listed top-down. */
export function ancestorsOf(goal: GoalNote, goals: readonly GoalNote[]): GoalRef[] {
  const byPath = new Map(goals.map(note => [note.path, note]));
  const chain: GoalRef[] = [];
  const seen = new Set([goal.path]);
  let parent = goal.parent;
  while (parent && !seen.has(parent.path)) {
    chain.push(parent);
    seen.add(parent.path);
    parent = byPath.get(parent.path)?.parent ?? null;
  }
  return chain.reverse();
}

/**
 * One goal with what sits under it: child goals in `compareGoals` order,
 * projects in the goal tree's order (`goal_order`, then name), and tasks
 * whose effective goal it is, the ones linked directly before the ones
 * inherited from a project. Warnings are those about the goal and its ancestors.
 */
export function buildGoalShow(input: GoalShowInput): GoalShowResult {
  const { goal } = input;
  // Obsidian decodes a note without its byte order mark, so the plugin never sees one.
  const text = input.raw.replace(/^\uFEFF/, '');
  const ancestors = ancestorsOf(goal, input.goals);
  const onPath = new Set([goal.path, ...ancestors.map(ancestor => ancestor.path)]);

  const projects = input.links.projects
    .filter(project => project.goalPath === goal.path)
    .sort((a, b) =>
      compareOrder(a.order, b.order) || a.name.localeCompare(b.name, 'ja') || a.path.localeCompare(b.path, 'en'))
    .map(({ path, name, status }) => ({ path, name, status }));

  const tasks = input.links.tasks
    .filter(task => task.goalPath === goal.path)
    .sort((a, b) =>
      SOURCE_RANK[a.source] - SOURCE_RANK[b.source] ||
      compareOrder(a.order, b.order) ||
      a.name.localeCompare(b.name, 'ja') ||
      a.path.localeCompare(b.path, 'en'))
    .map(({ taskId, path, name, source, projectPath }) => ({ taskId, path, name, source, projectPath }));

  return {
    goal,
    purpose: extractSection(text, PURPOSE_HEADINGS),
    successLine: extractSection(text, SUCCESS_LINE_HEADINGS),
    body: bodyOf(text),
    ancestors,
    children: input.goals.filter(note => note.parent?.path === goal.path).sort(compareGoals),
    projects,
    tasks,
    warnings: input.warnings.filter(warning => onPath.has(warning.path)),
  };
}
