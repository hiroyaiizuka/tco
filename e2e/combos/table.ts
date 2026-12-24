import type { CommandName } from './commands';
import type { Expected, StillFails } from './judge';
import type { StateName } from './states';

type Cell = Expected | StillFails;

/** The command succeeds, and changes what the command changes; `may` is what it changes over that here. */
export const ok = (...may: string[]): Expected => ({ code: 'ok', may });
/** The command refuses with this `code` and writes nothing. */
export const no = (code: string): Expected => ({ code, may: [] });

export const TABLE: Partial<Record<StateName, Partial<Record<CommandName, Cell>>>> = {
  'to do': {
    'list': ok(), 'today': ok(), 'show': ok(), 'log': ok(), 'context': ok(), 'doctor': ok(),
    'start': ok(), 'stop': no('conflict'), 'comment': no('conflict'), 'review': no('not_found'), 'reset': ok(), 'duplicate': ok(),
    'move to tomorrow': ok(), 'move --slot': ok(), 'delete': ok(), 'delete --permanent': ok(), 'restore': ok(),
    'edit --title': ok(), 'edit --estimate': ok(), 'remind': ok(), 'routinize': ok(), 'add the same name': ok(),
  },
  'started in Obsidian': {
    'list': ok(), 'today': ok(), 'show': ok(), 'log': ok(), 'context': ok(), 'doctor': ok(),
    'start': ok(), 'stop': ok(), 'stop running': ok(), 'comment': ok(), 'review': no('not_found'), 'reset': ok(), 'duplicate': ok(),
    'move to tomorrow': ok(), 'delete': no('conflict'), 'delete running': no('conflict'), 'delete --permanent': no('conflict'),
    'edit --title': ok(), 'edit --estimate': ok(), 'remind': ok(), 'routinize': ok(), 'add the same name': ok(),
  },
  'done by tco': {
    'list': ok(), 'today': ok(), 'show': ok(), 'log': ok(), 'context': ok(), 'doctor': ok(),
    'start': no('conflict'), 'stop': no('conflict'), 'comment': no('conflict'), 'review': ok(), 'reset': ok(), 'duplicate': ok(),
    'move to tomorrow': ok(), 'delete': ok(), 'delete --permanent': ok(), 'restore': ok(),
    'edit --title': ok(), 'edit --estimate': ok(), 'remind': ok(), 'routinize': ok(), 'add the same name': ok(),
  },
};
