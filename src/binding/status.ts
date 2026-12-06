/** The status state of a cell: the health state from its status query, or why it has none (spec 3.4, 3.6). */
export type StatusState = 'normal' | 'warning' | 'critical' | 'down' | 'missing' | 'stale';

/** Structured cause of a non-normal cell status, for problem grouping and hover cards. */
export type StatusProblemKind =
  | 'down'
  | 'critical'
  | 'warning'
  | 'stale'
  | 'no-data-down'
  | 'no-data-nodata'
  | 'no-value'
  | 'partial-no-value'
  | 'missing-timestamp'
  | 'unsupported-data'
  | 'query-failed'
  | 'loading'
  | 'invalid-binding'
  | 'unknown-class'
  | 'class-no-match'
  | 'unknown-query'
  | 'missing-attr'
  | 'matcher-error';

/** How old the oldest sample of a status is against its freshness limit (spec 3.5). */
export interface StaleAge {
  /** the time of the oldest last sample, in ms */
  sampleAt: number;
  /** the freshness limit, in ms */
  freshnessMs: number;
  /** true on a relative time range, false on an absolute range */
  relativeRange: boolean;
  /** the shift between the request start time and the range end in ms, on a relative range */
  lagMs?: number;
}

/**
 * The status of a cell (spec 3.4): the one type that the bind gives and that the painter, the card, the problem list
 * and the legend read. For a value state, `state` is the state of the display, and `color` and `text` are the exact
 * display of the value. A status with no value is `missing` (or `down` for `missing: down`), with the text "–" and no
 * colour: the painter takes the theme colour.
 */
export interface Status {
  /** the rank for the worst of N, the problem list and the legend */
  state: StatusState;
  /** the display colour of the value; a transparent colour keeps the drawn colour */
  color?: string;
  text: string;
  /** the refId of the status use; empty for a cell that cannot bind */
  refId: string;
  /** why the status has no value, or why it is stale */
  reason?: string;
  /** the raw value that gives `color` and `text`; the legend finds the mapping of the value with it */
  value?: number;
  /** structured cause for problem grouping and card texts */
  kind?: StatusProblemKind;
  /** partial coverage counts for `partial-no-value` */
  partial?: { empty: number; total: number };
  /** missing cell attribute name for `missing-attr` */
  missingAttr?: string;
  /** the age of the oldest sample, on a stale status */
  stale?: StaleAge;
}

/** The one test of a deadline against the clock: a sample is stale after `sampleAt + staleAfterMs`, not at it. */
export const isPast = (deadline: number, now: number): boolean => now > deadline;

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
