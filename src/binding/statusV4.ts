import { formattedValueToString, type GrafanaTheme2 } from '@grafana/data';
import { fieldDisplay } from '../query/frames';
import { reduceValues } from '../query/reduce';
import type { QuerySnapshot, Series } from '../query/snapshot';
import { severityOf } from './severity';
import { STATE_RANK, type Status, type StatusProblemKind } from './status';

/** The text of a cell with no data (spec 3.6). */
export const NO_DATA_TEXT = '–';

export interface StatusOptions {
  /** the refId of the status use; the problem list and the legend group by it */
  refId: string;
  /** `down`: zero series of a ready query is a proven outage */
  missing: 'nodata' | 'down';
  theme: GrafanaTheme2;
  /** the dashboard time zone, for a field with no display processor of Grafana */
  timeZone?: string;
}

/** The status of one series from its last finite value; undefined when it has no finite value. */
function valueStatus(series: Series, { refId, theme, timeZone }: StatusOptions): Status | undefined {
  const value = reduceValues(series.values, 'last');
  if (value === undefined) {
    return undefined;
  }
  const display = fieldDisplay(series.field, theme, timeZone)(value);
  const state = severityOf({ text: display.text, color: display.color ?? '' }, theme);
  return {
    state,
    color: display.color,
    text: formattedValueToString(display),
    refId,
    value,
    ...(state === 'normal' ? {} : { kind: state }),
  };
}

/**
 * The status of a use from the snapshot of its refId and the series that the cell selects (spec 3.6), in the order
 * of spec 3.7. A failed query, a first load and a series with no finite value are `missing` and never `down`:
 * `missing: down` applies only to zero series of a ready query. With N series the worst state wins; between two of
 * one rank, the first in the order wins. When a series with no value is the worst, the reason gives the coverage.
 * The caller handles a refId that no target has ("Unknown query", `unknown-ref`) before this: the snapshot of such a
 * refId is `empty`, and `missing: down` must not apply to it.
 */
/** The reason of a status whose query failed. */
export const QUERY_FAILED = 'Query failed';
/** The reason of a status whose query has no result yet (the first load): never shown in the problem icon. */
export const LOADING_DATA = 'Loading data';

export function statusOfUse(snapshot: QuerySnapshot, series: Series[], opts: StatusOptions): Status {
  const noValue = (
    reason: string,
    kind: StatusProblemKind,
    state: 'missing' | 'down' = 'missing',
    partial?: { empty: number; total: number }
  ): Status => ({
    state,
    text: NO_DATA_TEXT,
    refId: opts.refId,
    reason,
    kind,
    ...(partial ? { partial } : {}),
  });
  switch (snapshot.state) {
    case 'error':
      return noValue(QUERY_FAILED, 'query-failed');
    case 'unsupported':
      return noValue('Unsupported data', 'unsupported-data');
    case 'idle':
    case 'loading':
      return noValue(LOADING_DATA, 'loading');
  }
  if (!series.length) {
    return opts.missing === 'down' ? noValue('No data', 'no-data-down', 'down') : noValue('No data', 'no-data-nodata');
  }
  let worst: Status | undefined;
  let empty = 0;
  for (const item of series) {
    let status = valueStatus(item, opts);
    if (!status) {
      empty++;
      status = noValue('No value', 'no-value');
    }
    if (!worst || STATE_RANK[status.state] < STATE_RANK[worst.state]) {
      worst = status;
    }
  }
  return worst!.state === 'missing' && empty < series.length
    ? noValue(`${empty} of ${series.length} series have no value`, 'partial-no-value', 'missing', {
        empty,
        total: series.length,
      })
    : worst!;
}
