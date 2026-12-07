import type { StatusState } from '../types';

export type { StaleAge, Status, StatusProblemKind, StatusState } from '../types';
export { isPast } from '../util/useSampleStale';

/** The level a state shows as: the paint, the status text and the legend tell only these apart. */
export type StatusLevel = 'critical' | 'warning' | 'missing' | 'normal';

/** Down and critical are critical, warning and stale are warning; missing and normal stay as they are. */
export function statusLevel(state: StatusState): StatusLevel {
  return state === 'down' || state === 'critical'
    ? 'critical'
    : state === 'warning' || state === 'stale'
      ? 'warning'
      : state;
}

/** The rank of each state, worst first: the worst of N series is the state with the lowest rank. */
export const STATE_RANK: Record<StatusState, number> = {
  down: 0,
  critical: 1,
  warning: 2,
  stale: 3,
  missing: 4,
  normal: 5,
};
