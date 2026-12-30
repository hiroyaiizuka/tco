import { assertBuilt } from '../tco';
import { Box, Workshop } from './box';
import { COMMANDS, type CommandName } from './commands';
import { judge, verdict, type Built } from './judge';
import { bystander, daysOf, type State } from './making';
import { STATES, type StateName } from './states';
import { TABLE } from './table';
import { worldOf } from './world';

// board.ts takes the plugin's rules from there, which need this name of it and not the sources of tco it loads.
jest.mock('../../tests/integration/execution-sandbox', () => ({ LOG: 'TaskChute/Log' }));

/**
 * Every state of a task against every command that makes sense on it (LEV-748), each judged by the same rules
 * (judge.ts). Not a part of `npm run test:e2e`: `npm run test:combos` runs it, and CI does on Linux (docs/harness.md).
 */
assertBuilt();
const shop = new Workshop();
afterAll(() => shop.dispose());

const once = <K, V>(make: (key: K) => Promise<V>): (key: K) => Promise<V> => {
  const known = new Map<K, Promise<V>>();
  return key => {
    const value = known.get(key) ?? make(key);
    known.set(key, value);
    return value;
  };
};

/** The vault every state of these days starts from, and its bystander. */
const vaultOf = once(async (days: Box['days']) => {
  const box = Box.fresh(shop, days);
  return { box, other: await bystander(box) };
});

const stateOf = once(async (name: StateName): Promise<Built> => {
  const state: State = STATES[name];
  const base = await vaultOf(daysOf(state));
  const box = base.box.copy();
  const { cast, shows } = await state.make(box);
  cast.tasks.other = base.other;
  return { box, cast, shows, world: await worldOf(box, cast) };
});

describe.each(Object.keys(TABLE) as StateName[])('%s', name => {
  it.concurrent.each(Object.keys(TABLE[name]) as CommandName[])('%s', async command => {
    const built = await stateOf(name);
    const cell = TABLE[name][command]!;
    const judged = await judge(built, COMMANDS[command], 'issue' in cell ? cell.expected : cell);
    const wrong = verdict(cell, judged);
    if (wrong !== null) throw new Error(wrong);
  }, 60_000);
});

it('detects a moved copy that lost its slot or scheduled time', async () => {
  const built = await stateOf('with a duplicate');
  const box = built.box.copy();
  const move = COMMANDS['move to tomorrow'];
  const answer = await box.tco(...move.args(built));
  const after = await worldOf(box, built.cast);
  const copy = after.rows.tomorrow.find(row => row.instanceId === built.cast.copies!.copy)!;
  const failures = () => move.claims!(answer, after, built).filter(Boolean);
  expect(failures()).toEqual([]);
  for (const field of ['slotKey', 'scheduledTime']) {
    const value = copy[field];
    delete copy[field];
    expect(failures()).toEqual([expect.stringContaining(field)]);
    copy[field] = value;
  }
});

it('keeps a running copy on its day without bringing back the original', async () => {
  const built = await stateOf('only the duplicate started');
  const box = built.box.copy();
  await box.tco(...COMMANDS['move to tomorrow'].args(built));
  const after = await worldOf(box, built.cast);
  expect(after.boards.today).toContain(`copy ${built.cast.tasks.own}`);
  expect(after.boards.today).not.toContain(`idle ${built.cast.tasks.own}`);
});
