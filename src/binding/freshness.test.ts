import { CoreApp, dateTime, FieldType, type DataQueryRequest, type TimeRange } from '@grafana/data';
import { describe, expect, it } from 'vitest';
import type { Series } from '../query/snapshot';
import type { CellPatch } from '../types';
import { cadenceOf, queryRange } from '../query/timing';
import { atClock, freshnessMs, staleCheck } from './freshness';
import { okHalf } from './halfTestKit';
import type { Status } from './status';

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

describe('freshnessMs', () => {
  it.each([
    ['5m', undefined, 300_000],
    ['1h', undefined, 3_600_000],
    ['10ms', undefined, 10],
    ['20s', undefined, 20_000],
    ['3x', 60_000, 180_000],
    ['1.5x', 20_000, 30_000],
    ['0s', undefined, 0],
    ['0x', 20_000, 0],
    ['3x', undefined, undefined],
    ['3x', 0, undefined],
    ['bad', 10, undefined],
  ])('resolves %s with cadence %s to %s ms', (policy, cadence, expected) => {
    expect(freshnessMs(policy, cadence)).toBe(expected);
  });
});

describe('staleCheck', () => {
  it('uses the oldest last non-null sample of all six status series', () => {
    const samples = Array.from({ length: 6 }, () => series([95_000, 100_000]));
    samples[5] = series([80_000, 100_000], [1, null]);
    expect(
      staleCheck(samples, {
        range: () => queryRange(range(), request().startTime),
        freshnessMs: 10_000,
        instant: false,
      })
    ).toEqual({ stale: false, deadline: 90_000, oldest: 80_000, relative: true, lag: 0 });
    expect(
      staleCheck(samples, {
        range: () => queryRange(range(100_000, dateTime(100_000))),
        freshnessMs: 10_000,
        instant: false,
      })
    ).toEqual({ stale: true, oldest: 80_000, relative: false });
  });

  it('uses strict age comparison at the end of an absolute range', () => {
    const ctx = { range: () => queryRange(range(100_000, '100000')), freshnessMs: 10_000, instant: false };
    expect(staleCheck([series([90_000])], ctx)).toEqual({ stale: false, oldest: 90_000, relative: false });
    expect(staleCheck([series([89_999])], ctx)).toEqual({ stale: true, oldest: 89_999, relative: false });
  });

  it('adds the relative range lag to the deadline and clamps a future range end to zero lag', () => {
    expect(
      staleCheck([series([95_000])], {
        range: () => queryRange(range(100_000, 'now-1h'), 3_700_000),
        freshnessMs: 10_000,
        instant: false,
      })
    ).toEqual({ stale: false, deadline: 3_705_000, oldest: 95_000, relative: true, lag: 3_600_000 });
    expect(
      staleCheck([series([95_000])], {
        range: () => queryRange(range(200_000, 'now/d'), request().startTime),
        freshnessMs: 10_000,
        instant: false,
      })
    ).toEqual({ stale: false, deadline: 105_000, oldest: 95_000, relative: true, lag: 0 });
  });

  it('uses zero lag when there is no request', () => {
    expect(
      staleCheck([series([95_000])], {
        range: () => queryRange(range()),
        freshnessMs: 10_000,
        instant: false,
      })
    ).toEqual({ stale: false, deadline: 105_000, oldest: 95_000, relative: true, lag: 0 });
  });

  it('does not check an instant-only target, including one with no timestamp', () => {
    const target = { refId: 'status', instant: true };
    const req = { ...request(), targets: [target] };
    expect(
      staleCheck([series([], [1])], {
        range: () => queryRange(range(), req.startTime),
        freshnessMs: 10_000,
        instant: target.instant && !('range' in target && target.range),
      })
    ).toEqual({ stale: false });
  });

  it('checks a target that has both instant and range results', () => {
    const target = { refId: 'status', instant: true, range: true };
    expect(
      staleCheck([series([95_000])], {
        range: () => queryRange(range(), request().startTime),
        freshnessMs: 10_000,
        instant: target.instant && !target.range,
      })
    ).toEqual({ stale: false, deadline: 105_000, oldest: 95_000, relative: true, lag: 0 });
  });

  it('reports a missing last sample timestamp, so the caller can show missing', () => {
    const ctx = { range: () => queryRange(range()), freshnessMs: 10_000, instant: false };
    expect(staleCheck([series([], [1])], ctx)).toEqual({ stale: false, reason: 'Sample timestamp is missing' });
    expect(staleCheck([series([NaN], [1])], ctx)).toEqual({ stale: false, reason: 'Sample timestamp is missing' });
  });

  it('skips a cadence policy when there are fewer than two points and no interval', () => {
    const samples = [series([1])];
    expect(
      staleCheck(samples, {
        range: () => queryRange(range()),
        freshnessMs: freshnessMs('3x', cadenceOf('status', undefined, samples)),
        instant: false,
      })
    ).toEqual({ stale: false });
  });

  it('leaves empty and all-null uses to the no-data status check', () => {
    const ctx = { range: () => queryRange(range()), freshnessMs: 10_000, instant: false };
    expect(staleCheck([], ctx)).toEqual({ stale: false });
    expect(staleCheck([series([1], [null])], ctx)).toEqual({ stale: false });
  });

  it('does not read the range for an instant query, no limit or no sample', () => {
    const range = () => {
      throw new Error('no time range');
    };
    expect(staleCheck([series([95_000])], { range, freshnessMs: 10_000, instant: true })).toEqual({ stale: false });
    expect(staleCheck([series([95_000])], { range, instant: false })).toEqual({ stale: false });
    expect(staleCheck([], { range, freshnessMs: 10_000, instant: false })).toEqual({ stale: false });
  });
});

describe('atClock', () => {
  const normal: Status = { state: 'normal', text: 'Up', refId: 'status' };
  const stale: Status = { state: 'stale', text: 'Up', refId: 'status', reason: 'Sample is stale', kind: 'stale' };
  /** One status cell as the bind gives it: the status at the range end, and the deadline of a relative range. */
  const bound = (timeRange: TimeRange, samples = [series([1000])]): Map<string, { patch: CellPatch }> => {
    const check = staleCheck(samples, { range: () => queryRange(timeRange), freshnessMs: 1000, instant: false });
    const status: Status = check.reason
      ? { state: 'missing', text: '–', refId: 'status', reason: check.reason }
      : check.stale
        ? stale
        : normal;
    return new Map([
      [
        'node-1',
        {
          patch: {
            cellId: 'node-1',
            urls: [],
            status,
            ...(check.deadline === undefined ? {} : { staleAfter: { at: check.deadline, status: stale } }),
          },
        },
      ],
    ]);
  };
  const relative = range(1000, 'now');

  it('gives the same map up to the deadline, and the stale status after it', () => {
    const cells = bound(relative);
    expect(cells.get('node-1')?.patch.staleAfter?.at).toBe(2000);
    expect(atClock(cells, 1000)).toBe(cells);
    // a sample is stale after its deadline, not at it
    expect(atClock(cells, 2000)).toBe(cells);
    const shown = atClock(cells, 2001);
    expect(shown).not.toBe(cells);
    expect(shown.get('node-1')?.patch.status).toBe(stale);
  });

  it('does not change the cells of the bind: the same cells are fresh again at an earlier moment', () => {
    const cells = bound(relative);
    const before = cells.get('node-1');
    atClock(cells, 5000);
    expect(cells.get('node-1')).toBe(before);
    expect(before?.patch.status).toBe(normal);
    expect(atClock(cells, 1500)).toBe(cells);
  });

  it('turns the cell stale when the oldest of six status series is past the limit', () => {
    const six = Array.from({ length: 6 }, () => series([1500]));
    six[5] = series([1000]);
    const cells = bound(relative, six);
    expect(atClock(cells, 2001).get('node-1')?.patch.status?.state).toBe('stale');
  });

  it('keeps an absolute range at its bound state at every moment', () => {
    const fresh = bound(range(2000, '2000'));
    const old = bound(range(2001, '2001'));
    expect(fresh.get('node-1')?.patch.status?.state).toBe('normal');
    expect(old.get('node-1')?.patch.status?.state).toBe('stale');
    expect(atClock(fresh, 3_600_000)).toBe(fresh);
    expect(atClock(old, 0)).toBe(old);
  });

  it('keeps a missing timestamp missing: it has no deadline', () => {
    const cells = bound(relative, [series([], [1])]);
    expect(atClock(cells, 3_600_000)).toBe(cells);
    expect(cells.get('node-1')?.patch.status).toMatchObject({
      state: 'missing',
      reason: 'Sample timestamp is missing',
    });
  });

  it('changes only the status of the cell whose deadline is past: its halves, its rows and the other cells stay', () => {
    const cells = bound(relative);
    const link = { a2b: okHalf({ capacity: 1_000_000_000, capacitySource: 'series' }) };
    const rows = [{ path: 'classes.host.rows[0]', kind: 'metadata' as const, text: 'node-1' }];
    const uses: unknown[] = [];
    const node = { patch: { ...cells.get('node-1')!.patch, link, rows }, uses };
    cells.set('node-1', node);
    const untouched = { patch: { cellId: 'link-1', urls: [], link } };
    cells.set('link-1', untouched);
    const later = bound(range(5000, 'now'), [series([5000])]).get('node-1')!;
    cells.set('node-2', { patch: { ...later.patch, cellId: 'node-2' } });
    const shown = atClock(cells, 2001);
    expect(shown.get('node-1')).toEqual({ patch: { ...node.patch, status: stale }, uses });
    // the copy of the cell keeps what the bind found for it
    expect((shown.get('node-1') as typeof node).uses).toBe(uses);
    expect(shown.get('node-1')?.patch.link).toBe(link);
    expect(shown.get('node-1')?.patch.rows).toBe(rows);
    expect(shown.get('link-1')).toBe(untouched);
    // the deadline of node-2 is 6000
    expect(shown.get('node-2')).toBe(cells.get('node-2'));
    expect([...shown.keys()]).toEqual([...cells.keys()]);
  });

  it('gives the stale status again for a cell that the pass already changed', () => {
    const once = atClock(bound(relative), 2001);
    expect(atClock(once, 9000).get('node-1')?.patch.status).toBe(stale);
  });
});
