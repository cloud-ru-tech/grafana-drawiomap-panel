import { dateTime, FieldType, LoadingState, toDataFrame, type DataFrame, type PanelData } from '@grafana/data';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expressionOf, panelErrors, panelQueries, settledRefIds, updateSettled } from './panelQueries';
import * as seriesIndex from './seriesIndex';
import * as timing from './timing';

const timeRange = { from: dateTime(0), to: dateTime(100), raw: { from: 'now-1h', to: 'now' } };
const frame = (refId = 'D', values = [1]): DataFrame => ({
  refId,
  length: values.length,
  fields: [
    { name: 'Time', type: FieldType.time, config: {}, values: values.map((_, i) => i * 1000) },
    { name: 'Value', type: FieldType.number, config: {}, values },
  ],
});
const data = (state: LoadingState, series: DataFrame[] = [], extra: Partial<PanelData> = {}): PanelData => ({
  state,
  timeRange,
  series,
  ...extra,
});
const request = (...targets: object[]) => ({ targets }) as PanelData['request'];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the state of a query', () => {
  it('is loading on the first load, when no frame has arrived', () => {
    expect(panelQueries(data(LoadingState.Loading)).query('D').state).toBe('loading');
    expect(panelQueries(data(LoadingState.NotStarted)).query('D').state).toBe('loading');
    expect(panelQueries(data(LoadingState.Streaming)).query('D').state).toBe('loading');
  });

  it('is loading for a query with no frame while another query of a partial first load has frames (A18)', () => {
    const partial = data(LoadingState.Loading, [frame('A')], { request: request({ refId: 'A' }, { refId: 'D' }) });
    expect(panelQueries(partial).query('A').state).toBe('ready');
    expect(panelQueries(partial).query('D').state).toBe('loading');
  });

  it('is empty for the placeholder of scenes (Done, no request, no series): a panel with no queries', () => {
    expect(panelQueries(data(LoadingState.Done)).query('D').state).toBe('empty');
  });

  it('is empty for a Done result with a request and no frame', () => {
    const done = data(LoadingState.Done, [], { request: request({ refId: 'D' }) });
    expect(panelQueries(done).query('D')).toMatchObject({ state: 'empty', frames: [], series: [], report: [] });
  });

  it('keeps the previous frames as ready data during a refresh', () => {
    const query = panelQueries(data(LoadingState.Loading, [frame()])).query('D');
    expect(query.state).toBe('ready');
    expect(query.frames).toEqual([frame()]);
    expect(query.series).toHaveLength(1);
  });

  it('is ready when the refresh completes', () => {
    expect(panelQueries(data(LoadingState.Done, [frame()])).query('D').state).toBe('ready');
  });

  it('reads the draw-before-data copy as loading and the placeholder of scenes as empty (ADR 0004)', () => {
    const placeholder = data(LoadingState.Done);
    const waiting = { ...placeholder, state: LoadingState.NotStarted };
    expect(panelQueries(placeholder).query('D').state).toBe('empty');
    expect(panelQueries(waiting).query('D').state).toBe('loading');
    expect(panelQueries(placeholder).query('D').state).toBe('empty');
  });
});

describe('a failed query', () => {
  it('keeps the previous error during a refresh after an error', () => {
    const failed = data(LoadingState.Loading, [frame()], { errors: [{ message: 'bad_data', refId: 'D' }] });
    expect(panelQueries(failed).query('D')).toMatchObject({
      state: 'error',
      message: 'bad_data',
      frames: [],
      series: [],
    });
  });

  it('fails every query for an error with no refId, also when previous frames exist (Grafana 12.3 and 12.4)', () => {
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const failed = data(LoadingState.Error, [frame()], { error: { message: 'dial tcp' } });
    expect(panelQueries(failed).query('D')).toMatchObject({ state: 'error', message: 'dial tcp', frames: [] });
  });

  it('fails every query for an error state with no error', () => {
    expect(panelQueries(data(LoadingState.Error, [frame()])).query('D')).toMatchObject({
      state: 'error',
      message: 'Panel query failed.',
    });
  });

  it('does not fail a query for the error of another query', () => {
    const failed = data(LoadingState.Error, [frame('A')], { errors: [{ refId: 'B', message: 'bad' }] });
    expect(panelQueries(failed).query('A').state).toBe('ready');
    expect(panelQueries(failed).query('C').state).toBe('empty');
  });

  it('gives the default message for an error with no message and keeps a blank message', () => {
    const failed = data(LoadingState.Error, [], { errors: [{ refId: 'A' }, { refId: 'B', message: '' }] });
    expect(panelQueries(failed).query('A')).toMatchObject({ state: 'error', message: 'Panel query failed.' });
    expect(panelQueries(failed).query('B')).toMatchObject({ state: 'error', message: '' });
  });
});

describe('panelErrors', () => {
  it('merges `errors` with the deprecated `error`: the first error of each query and the first with no refId', () => {
    const errors = panelErrors({
      errors: [{ refId: 'A', message: 'first' }, { refId: 'A', message: 'second' }, { message: 'wide' }],
      error: { message: 'thrown' },
    });
    expect([...errors.byRefId]).toEqual([['A', { refId: 'A', message: 'first' }]]);
    expect(errors.requestWide).toEqual({ message: 'wide' });
    expect(panelErrors({ error: { message: 'thrown' } }).requestWide).toEqual({ message: 'thrown' });
    expect(panelErrors({})).toEqual({ byRefId: new Map(), requestWide: undefined });
  });

  it('gives a query its own error before the request-wide error', () => {
    const model = panelQueries(
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      data(LoadingState.Error, [], { errors: [{ refId: 'A', message: 'own' }], error: { message: 'wide' } })
    );
    expect(model.query('A')).toMatchObject({ state: 'error', message: 'own' });
    expect(model.query('B')).toMatchObject({ state: 'error', message: 'wide' });
  });
});

describe('the targets', () => {
  it('reads the refIds of the request, also those with no frame', () => {
    const model = panelQueries(
      data(LoadingState.Done, [frame('tx')], { request: request({ refId: 'up' }, { refId: 'tx' }, { refId: 'up' }) })
    );
    expect(model.refIds).toEqual(['up', 'tx']);
    expect(model.hasTargets).toBe(true);
    expect(model.has('up')).toBe(true);
    expect(model.has('other')).toBe(false);
  });

  it('falls back to the frames without a request', () => {
    const model = panelQueries(data(LoadingState.Done, [frame('A'), toDataFrame({ fields: [] }), frame('A')]));
    expect(model.refIds).toEqual(['A']);
    expect(model.hasTargets).toBe(false);
    expect(model.has('A')).toBe(true);
    expect(model.has('B')).toBe(false);
  });

  it('reads the instant flag, the expression and the datasource of a target', () => {
    const datasource = { type: 'prometheus', uid: 'p' };
    const model = panelQueries(
      data(LoadingState.Done, [], {
        request: request(
          { refId: 'A', instant: true, expr: 'up', datasource },
          { refId: 'B', instant: true, range: true, rawSql: ' ', query: 'select 1' },
          { refId: 'C' }
        ),
      })
    );
    expect(model.query('A')).toMatchObject({ instant: true, expression: 'up', datasource });
    expect(model.query('B')).toMatchObject({ instant: false, expression: 'select 1' });
    expect(model.query('C')).toMatchObject({ instant: false, expression: undefined, datasource: undefined });
    expect(model.query('unknown').instant).toBe(false);
    expect(expressionOf(undefined)).toBeUndefined();
  });

  it('reads the range of the request', () => {
    const lagging = data(LoadingState.Done, [], { request: { ...request()!, startTime: 250 } });
    expect(panelQueries(lagging).range).toEqual({ to: 100, relative: true, lagMs: 150 });
    const absolute = {
      ...data(LoadingState.Done),
      timeRange: { ...timeRange, raw: { from: dateTime(0), to: dateTime(100) } },
    };
    expect(panelQueries(absolute).range).toEqual({ to: 100, relative: false, lagMs: 0 });
  });

  it('reads the time range only when the stale check asks for it', () => {
    const noRange = { ...data(LoadingState.Done, [frame()]), timeRange: undefined as never };
    expect(panelQueries(noRange).query('D').state).toBe('ready');
    expect(panelQueries(noRange, new Set(['D'])).refIds).toEqual(['D']);
  });
});

describe('one read model for each data object', () => {
  it('gives the same model and the same query for the same data, and a new one for a copy', () => {
    const packet = data(LoadingState.Done, [frame()]);
    const model = panelQueries(packet);
    expect(panelQueries(packet)).toBe(model);
    expect(model.query('D')).toBe(model.query('D'));
    expect(model.query('OTHER')).not.toBe(model.query('D'));
    expect(panelQueries({ ...packet })).not.toBe(model);
  });

  it('indexes the series of a query once for every read and every settled view', () => {
    const index = vi.spyOn(seriesIndex, 'indexSeries');
    const packet = data(LoadingState.Loading, [frame('A'), frame('D')]);
    const first = panelQueries(packet).query('D');
    const settled = new Set(['D']);
    expect(panelQueries(packet, settled).query('D')).toBe(first);
    expect(panelQueries(packet, new Set(['A'])).query('D').series).toBe(first.series);
    expect(panelQueries(packet, settled)).toBe(panelQueries(packet, settled));
    expect(index).toHaveBeenCalledTimes(1);
  });

  it('finds the cadence of a query on the first read only', () => {
    const cadence = vi.spyOn(timing, 'cadenceOf');
    const query = panelQueries(data(LoadingState.Done, [frame('D', [1, 2, 3])])).query('D');
    expect(cadence).not.toHaveBeenCalled();
    expect(query.cadenceMs).toBe(1000);
    expect(query.cadenceMs).toBe(1000);
    expect(cadence).toHaveBeenCalledTimes(1);
  });

  it('copies the frames of a query at the boundary: an append in place does not reach the model', () => {
    const packet = data(LoadingState.Streaming, [frame(), frame('OTHER')]);
    const query = panelQueries(packet).query('D');
    expect(query.frames).toHaveLength(1);
    expect(query.frames[0]).not.toBe(packet.series[0]);
    expect(query.frames[0].fields[1].config).toBe(packet.series[0].fields[1].config);
    packet.series[0].fields[0].values.push(1000);
    packet.series[0].fields[1].values.push(2);
    packet.series[0].length++;
    expect(query.frames[0].fields[1].values).toEqual([1]);
    expect(query.series[0].values).toEqual([1]);
    expect(panelQueries(packet).query('D').series[0].values).toEqual([1]);
    // the next packet is a new data object
    expect(panelQueries({ ...packet }).query('D').series[0].values).toEqual([1, 2]);
  });

  it('reads each numeric field of a wide frame as a series: the series share the one copy of the time column', () => {
    const wide: DataFrame = {
      refId: 'D',
      length: 2,
      fields: [
        { name: 'Time', type: FieldType.time, config: {}, values: [0, 1000] },
        { name: 'Value', type: FieldType.number, config: {}, labels: { device: 'device-0' }, values: [1, 2] },
        { name: 'Value', type: FieldType.number, config: {}, labels: { device: 'device-1' }, values: [3, null] },
      ],
    };
    const query = panelQueries(data(LoadingState.Done, [wide])).query('D');
    expect(query).toMatchObject({
      state: 'ready',
      report: [],
      series: [
        { refId: 'D', labels: { device: 'device-0' }, values: [1, 2] },
        { refId: 'D', labels: { device: 'device-1' }, values: [3, null] },
      ],
    });
    expect(query.series[0].times).toBe(query.frames[0].fields[0].values);
    expect(query.series[1].times).toBe(query.series[0].times);
    expect(query.series[0].times).not.toBe(wide.fields[0].values);
  });
});

describe('the settled queries', () => {
  const targets = request({ refId: 'A' }, { refId: 'B' });

  it('settles the targets of a Done, Streaming or Error result, also those with no frame', () => {
    expect(settledRefIds(data(LoadingState.Done, [frame('A')], { request: targets }))).toEqual(['A', 'B']);
    expect(settledRefIds(data(LoadingState.Streaming, [], { request: targets }))).toEqual(['A', 'B']);
    expect(settledRefIds(data(LoadingState.Error, [], { request: targets }))).toEqual(['A', 'B']);
    expect(settledRefIds(data(LoadingState.Loading, [frame('A')], { request: targets }))).toEqual([]);
    expect(settledRefIds(data(LoadingState.NotStarted))).toEqual([]);
  });

  it('settles the frames and the failed queries of a result with no request', () => {
    const failed = data(LoadingState.Error, [frame('A')], {
      errors: [{ refId: 'B', message: 'bad' }, { message: 'x' }],
    });
    expect(settledRefIds(failed)).toEqual(['A', 'B']);
  });

  it('keeps a settled query empty during a refresh, and a query that waits for its first result loading', () => {
    const settled = updateSettled(new Set(), data(LoadingState.Done, [], { request: targets }));
    expect([...settled]).toEqual(['A', 'B']);
    const refresh = data(LoadingState.Loading, [], { request: targets });
    expect(panelQueries(refresh).query('B').state).toBe('loading');
    expect(panelQueries(refresh, settled).query('B').state).toBe('empty');
    expect(panelQueries(refresh, new Set(['A'])).query('B').state).toBe('loading');
    const stream = data(LoadingState.Streaming, [frame('A')], { request: targets });
    expect(panelQueries(stream, settled).query('A').state).toBe('ready');
    expect(panelQueries(stream, settled).query('B').state).toBe('empty');
    const keptFrames = data(LoadingState.NotStarted, [frame('A')], { request: targets });
    expect(panelQueries(keptFrames, settled).query('B').state).toBe('empty');
  });

  it('gives each settled set of one loading data object its own view, and the views do not mix', () => {
    const refresh = data(LoadingState.Loading, [], { request: targets });
    const onlyA = new Set(['A']);
    const onlyB = new Set(['B']);
    const viewA = panelQueries(refresh, onlyA);
    const viewB = panelQueries(refresh, onlyB);
    expect(viewA).not.toBe(viewB);
    expect([viewA.query('A').state, viewA.query('B').state]).toEqual(['empty', 'loading']);
    expect([viewB.query('A').state, viewB.query('B').state]).toEqual(['loading', 'empty']);
    // a read of the other set does not change the cached view of the first one
    expect(panelQueries(refresh, onlyA)).toBe(viewA);
    expect([viewA.query('A').state, viewA.query('B').state]).toEqual(['empty', 'loading']);
  });

  it('keeps every query loading before the first packet of a panel that drew before its data', () => {
    const waiting = data(LoadingState.NotStarted);
    expect(panelQueries(waiting, new Set(['B'])).query('B').state).toBe('loading');
  });

  it('gives the same set when nothing changes', () => {
    const settled = updateSettled(new Set(), data(LoadingState.Done, [], { request: targets }));
    expect(updateSettled(settled, data(LoadingState.Loading, [], { request: targets }))).toBe(settled);
    expect(updateSettled(settled, data(LoadingState.Done, [frame('A')], { request: targets }))).toBe(settled);
    expect(updateSettled(settled, data(LoadingState.Loading))).toBe(settled);
    const none = new Set<string>();
    expect(updateSettled(none, data(LoadingState.Loading, [], { request: targets }))).toBe(none);
  });

  it('forgets a removed target, so the same refId starts a first load when it is added again', () => {
    const settled = updateSettled(new Set(), data(LoadingState.Done, [], { request: targets }));
    const removed = updateSettled(settled, data(LoadingState.Loading, [], { request: request({ refId: 'A' }) }));
    expect([...removed]).toEqual(['A']);
    const added = data(LoadingState.Loading, [], { request: targets });
    expect(panelQueries(added, updateSettled(removed, added)).query('B').state).toBe('loading');
  });
});
