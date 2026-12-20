import { isSafeString } from '../utils/security.js';
import { utcTimeOf } from '../utils/date.js';
import { processFrontMatter, readFrontMatter } from '../utils/obsidianFrontmatter.js';
import { TcoError } from '../utils/tcoError.js';
import { isMissing } from '../utils/unreadable.js';
import { sha256Hex, type VaultService } from './VaultService.js';
import type { AskSource } from './askSource.js';

export type Question = AskSource & { question: string; options: string[]; recommend?: string };
export type QuestionState =
  | { status: 'needs_you' | 'canceled'; answer: null } |
  { status: 'done'; answer: string };

export function identify(request: Question) {
  const { taskId, bot, runId, question } = request;
  const dedupeKey = JSON.stringify(['question', taskId === undefined ? 'bot' : 'task', taskId ?? bot, runId, question]);
  return { itemId: `q-${sha256Hex(dedupeKey)}`, dedupeKey, ...request };
}

type Identified = ReturnType<typeof identify>;

export function questionText(item: Identified, project: string | null): string {
  return processFrontMatter('', data => Object.assign(data, {
    schemaVersion: 1, kind: 'question', status: 'needs_you', createdAt: new Date().toISOString(),
    ...item, ...(project === null ? {} : { project }),
  }));
}

function utc(value: unknown): boolean {
  return typeof value === 'string' && utcTimeOf(value.replace(/(T\d\d:\d\d:\d\d)Z$/, '$1.000Z')) !== null;
}

function choice(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && isSafeString(value);
}

function stateOf(data: Record<string, unknown>, item: Identified): QuestionState {
  const { status, answer, options, recommend } = data;
  const { itemId } = item;
  const broken = new TcoError('io_error', `Invalid question note for ${itemId}. Check the file before retrying.`);
  if (data.schemaVersion !== 1 || data.kind !== 'question' || data.itemId !== itemId || !utc(data.createdAt) ||
    data.taskId !== item.taskId || data.bot !== item.bot || data.runId !== item.runId || data.question !== item.question ||
    data.dedupeKey !== item.dedupeKey || !Array.isArray(options) || options.length < 2 || !options.every(choice) ||
    (recommend !== undefined && (!choice(recommend) || !options.includes(recommend))) ||
    ['to', 'operationId', 'cliOptions', 'sessionId'].some(key => Object.hasOwn(data, key))) throw broken;

  if (options.length !== item.options.length || options.some((value, i) => value !== item.options[i]) || recommend !== item.recommend) {
    throw new TcoError('conflict', `Question ${itemId} already has different choices, order or recommendation.`, {
      details: { reason: 'question_conflict', itemId },
    });
  }
  if (status === 'done' && typeof answer === 'string' && options.includes(answer) && utc(data.answeredAt) && data.answeredVia === 'ui') {
    return { status, answer };
  }
  if ((status === 'needs_you' || status === 'canceled') && answer === undefined && data.answeredAt === undefined && data.answeredVia === undefined) {
    return { status, answer: null };
  }
  throw broken;
}

export async function readQuestion(vault: VaultService, path: string, item: Identified): Promise<QuestionState | null> {
  await vault.assertUnlinked(path);
  let text;
  try {
    text = await vault.readRegularFile(path);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  if (text === null) throw new TcoError('io_error', `${path} is not a regular file.`);
  return stateOf(readFrontMatter(text), item);
}
