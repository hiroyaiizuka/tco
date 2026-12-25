import { ONE_OFF_STATES } from './oneOffStates';
import { OTHER_STATES } from './otherStates';

/** The rows of the table, by name. Each is made once, on a vault that also has the bystander `other` (making.ts). */
export const STATES = { ...ONE_OFF_STATES, ...OTHER_STATES };

export type StateName = keyof typeof STATES;
