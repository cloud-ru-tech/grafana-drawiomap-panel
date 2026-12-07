import { createTheme, dateTime, FieldType, LoadingState, type DataFrame, type PanelData } from '@grafana/data';
import { afterEach, expect, it, vi } from 'vitest';
import { applyContract, cellMetaFromAttrs } from '../adapter/portograph';
import { validateConfig } from '../config/validate';
import type { CellEntry } from '../types';
import { bind } from './bind';
import { seriesOf } from './boundTestKit';
import { bindContextFor } from './context';
import * as seriesIndex from '../query/seriesIndex';
import * as timing from '../query/timing';

const ctx = bindContextFor({
  theme: createTheme(),
  replaceVariables: (s) => s,
  timeZone: 'utc',
  linkWidth: { min: 2, max: 10 },
});

const frame = (job: string, times: number[]): DataFrame => ({
  refId: 'up',
  length: times.length,
  fields: [
    { name: 'Time', type: FieldType.time, config: {}, values: times },
    { name: 'Value', type: FieldType.number, config: {}, labels: { job }, values: times.map(() => 1) },
  ],
});

/** Data with no request: no step, so the cadence is the median step of the samples. Each call binds the same data. */
function binderWithoutRequest(frames: DataFrame[]) {
  const metas = frames.map((f) =>
    cellMetaFromAttrs(f.fields[1].labels!.job, { bind: 'host', key: f.fields[1].labels!.job }, false)
  );
  applyContract(metas);
  const index = new Map(metas.map((meta) => [meta.id, { meta } as CellEntry]));
  const timeRange = { from: dateTime(0), to: dateTime(120_000), raw: { from: dateTime(0), to: dateTime(120_000) } };
  const data: PanelData = { state: LoadingState.Done, series: frames, timeRange };
  const validated = validateConfig({
    version: 4,
    classes: { host: { match: { key: 'job' }, status: 'up', freshness: '1x' } },
  });
  return () => bind({ index, validated, data, ctx });
}

afterEach(() => {
  vi.restoreAllMocks();
});

it('finds the cadence of a query once per bind, not once per cell', () => {
  const frames = [...Array.from({ length: 20 }, (_, i) => frame(`h${i}`, [0, 60_000, 120_000])), frame('old', [0])];
  // The test files of the logic project share one module cache, so the spy replaces the export instead of mocking it.
  const spy = vi.spyOn(timing, 'cadenceOf');
  const r = binderWithoutRequest(frames)();
  expect(spy).toHaveBeenCalledTimes(1);
  // the median step is 60 s, so one factor of the cadence is 60 s: only the cell with the sample at 0 is stale
  expect(r.cells.get('h0')?.patch?.status).toMatchObject({ state: 'normal' });
  expect(r.cells.get('old')?.patch?.status).toMatchObject({ state: 'stale' });
});

it('indexes the series and finds the cadence once for each data object, not once for each bind', () => {
  const bind = binderWithoutRequest([frame('h0', [0, 60_000, 120_000]), frame('old', [0])]);
  const index = vi.spyOn(seriesIndex, 'indexSeries');
  const cadence = vi.spyOn(timing, 'cadenceOf');
  const first = bind();
  // a settled keystroke of the bindings editor binds the same data again
  const second = bind();
  expect(index).toHaveBeenCalledTimes(1);
  expect(cadence).toHaveBeenCalledTimes(1);
  expect(second.cells.get('old')?.patch?.status).toEqual(first.cells.get('old')?.patch?.status);
  expect(seriesOf(second, 'h0', 'status')).toEqual(seriesOf(first, 'h0', 'status'));
});
