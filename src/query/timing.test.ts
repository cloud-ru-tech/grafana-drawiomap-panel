import { CoreApp, dateTime, FieldType, type DataQueryRequest, type TimeRange } from '@grafana/data';
import { describe, expect, it } from 'vitest';
import type { Series } from './snapshot';
import { cadenceOf, durationMs, queryRange } from './timing';

const range = (to = 100_000, rawTo: TimeRange['raw']['to'] = 'now'): TimeRange => ({
  from: dateTime(0),
  to: dateTime(to),
  raw: { from: 'now-1h', to: rawTo },
});
const request = (intervalMs = 0, interval?: string): DataQueryRequest => ({
  requestId: 'demo',
  app: CoreApp.Dashboard,
  startTime: 100_000,
  range: range(),
  timezone: 'utc',
  scopedVars: {},
  interval: '',
  intervalMs,
  targets: [Object.assign({ refId: 'status' }, { interval })],
});
const series = (times: number[], values: Array<number | null> = times.map(() => 1), refId = 'status'): Series => ({
  refId,
  labels: { name: 'node-1' },
  field: { name: 'Value', type: FieldType.number, config: {}, values },
  frameIndex: 0,
  fieldIndex: 1,
  times,
  values,
});

describe('cadenceOf', () => {
  it('uses the larger of the request step and the matching target minimum step', () => {
    expect(cadenceOf('status', request(15_000, '1m'), [])).toBe(60_000);
    expect(cadenceOf('status', request(90_000, '1m'), [])).toBe(90_000);
    expect(cadenceOf('other', request(15_000, '1m'), [])).toBe(15_000);
    expect(cadenceOf('status', request(0, '1m'), [])).toBe(60_000);
  });

  it('uses the median positive step of that refId when the intervals are absent or zero', () => {
    const samples = [series([0, 10_000, 30_000, 60_000]), series([0, 999_000], undefined, 'other')];
    expect(cadenceOf('status', undefined, samples)).toBe(20_000);
    expect(cadenceOf('status', request(0, '0s'), samples)).toBe(20_000);
    expect(cadenceOf('status', undefined, [series([0, 10_000, 40_000])])).toBe(20_000);
  });

  it('does not infer a step between distinct series or from invalid timestamps', () => {
    expect(cadenceOf('status', undefined, [series([1]), series([100_000])])).toBeUndefined();
    expect(cadenceOf('status', undefined, [series([0, 0, NaN])])).toBeUndefined();
    expect(cadenceOf('status', request(0, 'bad'), [series([0, 20_000])])).toBe(20_000);
  });
});

describe('queryRange', () => {
  it('reads a range that ends at now as relative, with the lag of the request start past the range end', () => {
    expect(queryRange(range(), 100_000)).toEqual({ to: 100_000, relative: true, lagMs: 0 });
    expect(queryRange(range(100_000, 'now-1h'), 3_700_000)).toEqual({ to: 100_000, relative: true, lagMs: 3_600_000 });
    expect(queryRange(range(200_000, 'now/d'), 100_000)).toEqual({ to: 200_000, relative: true, lagMs: 0 });
    expect(queryRange(range())).toEqual({ to: 100_000, relative: true, lagMs: 0 });
  });

  it('reads a fixed range end as absolute', () => {
    expect(queryRange(range(100_000, dateTime(100_000)), 500_000).relative).toBe(false);
    expect(queryRange(range(100_000, '100000')).relative).toBe(false);
  });
});

describe('durationMs', () => {
  it('reads a Grafana interval and rejects other values', () => {
    expect(durationMs('1m')).toBe(60_000);
    expect(durationMs('0s')).toBe(0);
    expect(durationMs('bad')).toBeUndefined();
    expect(durationMs(60_000)).toBeUndefined();
    expect(durationMs(undefined)).toBeUndefined();
  });
});
