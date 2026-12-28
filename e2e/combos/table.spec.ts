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
