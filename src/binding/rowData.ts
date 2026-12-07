import { FieldType, type Field } from '@grafana/data';
import type { HistoryModel } from '../query/frames';
import { PANEL_QUERY_FAILED } from '../query/panelQueries';
import { alignUpdown, reduceAcross, type AcrossReduce } from '../query/reduce';
import type { QuerySnapshot, Series } from '../query/snapshot';
import { defaultReduce } from '../query/units';

/**
 * The helpers that the bind and the card share for the data of one use: the display field of a row and the history of
 * an `updown` direction.
 */

/** The value fields of a row, a text or a chart that format a value. */
export type Show = { unit?: string; decimals?: number };

/**
 * The field with the `unit` and `decimals` of a use: a new display processor reads them (spec 3.7 "Format").
 * The result is cached for each field object and format. This holds only because a field is never changed after it
 * is made: Grafana makes new field objects for each data event. A changed field would show a stale format.
 */
export function shownField(field: Field, show: Show): Field {
  if (show.unit === undefined && show.decimals === undefined) {
    return field;
  }
  // one shown field for each field object and format: the display caches key on the field object
  const key = JSON.stringify([show.unit ?? null, show.decimals ?? null]);
  let byKey = shown.get(field);
  if (!byKey) {
    byKey = new Map();
    shown.set(field, byKey);
  }
  let made = byKey.get(key);
  if (!made) {
    if (byKey.size >= MAX_SHOWN_PER_FIELD) {
      byKey.clear(); // a long-lived field (the shared capacity field) must not collect formats without end
    }
    made = shownFieldOf(field, show);
    byKey.set(key, made);
  }
  return made;
}

const MAX_SHOWN_PER_FIELD = 16;
const shown = new WeakMap<Field, Map<string, Field>>();

function shownFieldOf(field: Field, show: Show): Field {
  const config = { ...field.config };
  if (show.unit !== undefined) {
    config.unit = show.unit;
  }
  if (show.decimals !== undefined) {
    config.decimals = show.decimals;
  }
  return { ...field, config, display: undefined };
}

/**
 * The values of one series that alignUpdown gives back unchanged: each value is null or finite. A negative zero stays
 * only for the max reduce: a sum or a mean adds it to zero. indexSeries gives such values, a unit conversion may not.
 */
function copiedByAlign(values: ReadonlyArray<number | null>, how: AcrossReduce): boolean {
  for (const v of values) {
    if (v !== null && (!Number.isFinite(v) || (how !== 'max' && Object.is(v, -0)))) {
      return false;
    }
  }
  return true;
}

/**
 * The history of an `updown` direction: one series as it is, N series reduced at each timestamp (spec 3.7). A
 * timestamp where one of the series has no value is a gap. The default reduce comes from the unit of the first series.
 */
export function directionHistory(
  r: { snapshot: QuerySnapshot; series: Series[] },
  reduce?: AcrossReduce
): HistoryModel {
  const { state } = r.snapshot;
  if (state === 'error') {
    // the history never carries the error text of the datasource: the problem list shows it
    return { state, message: PANEL_QUERY_FAILED };
  }
  if (state !== 'ready' || !r.series.length) {
    return { state: state === 'loading' ? 'loading' : 'empty' };
  }
  const first = r.series[0];
  const how = reduce ?? defaultReduce(first.field.config.unit);
  // One series needs no align when the align would copy it as it is. Values that a unit conversion made infinite, and
  // a negative zero that a sum or a mean turns into zero, go through the general path.
  let aligned: { times: number[]; values: Array<number | null> } = first;
  let latest: number | undefined;
  if (r.series.length > 1 || !copiedByAlign(first.values, how)) {
    const reduced = reduceAcross(r.series, how);
    latest = 'mismatch' in reduced || reduced.value === null ? undefined : reduced.value;
    aligned = alignUpdown(r.series, how);
  }
  const { times, values } = aligned;
  let last = values.length - 1;
  while (last >= 0 && values[last] === null) {
    last--;
  }
  if (aligned === first && last >= 0) {
    latest = values[last] as number;
  }
  return {
    state: 'ready',
    field: { ...first.field, values } as Field<number | null>,
    timeField: { name: 'Time', type: FieldType.time, config: {}, values: times },
    timestamps: times,
    values,
    latestValue: latest,
    sampleAt: last >= 0 ? times[last] : undefined,
  };
}
