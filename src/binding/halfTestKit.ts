import { FieldType, type Field } from '@grafana/data';
import type { HalfEmpty, HalfState, HalfValue, SeriesInfo } from '../types';

// Fixtures for the tests that paint or read a link half. No production code imports this file.

const field: Field = { name: 'Value', type: FieldType.number, values: [], config: {} };

/** A series with no samples, for a test that reads only its field or its refId. */
export const testSeries = (refId = 'A'): SeriesInfo => ({
  refId,
  name: 'Value',
  labels: {},
  values: [],
  field,
  frame: { fields: [field], length: 0 },
});

/** A link half with a value: 41 Mb/s, green, the first threshold step, no capacity. `over` replaces any field. */
export const okHalf = (over: Partial<HalfValue> = {}): HalfValue => ({
  status: 'ok',
  color: '#00ff00',
  width: 2,
  label: '41 Mb/s',
  stepIndex: 0,
  value: 41e6,
  display: { text: '41', suffix: ' Mb/s', numeric: 41e6 },
  series: testSeries(),
  ...over,
});

/** A link half with no value: grey, the least width. `over` replaces any field, `unbound` included. */
export const emptyHalf = (over: Partial<HalfEmpty> = {}): HalfEmpty => ({
  status: 'nodata',
  color: '#808080',
  width: 2,
  label: 'no data',
  stepIndex: -1,
  ...over,
});

/** The half as a half with a value. It throws for a half with none, so a test reads `percent` or `value` after it. */
export function withValue(half: HalfState | undefined): HalfValue {
  if (half?.status !== 'ok') {
    throw new Error(`expected a half with a value, got ${half?.status ?? 'no half'}`);
  }
  return half;
}
