import { act, renderHook } from '@testing-library/react';
import {
  CoreApp,
  createTheme,
  dateTime,
  FieldType,
  LoadingState,
  ThresholdsMode,
  type DataFrame,
  type DataQueryRequest,
  type PanelData,
  type TimeRange,
} from '@grafana/data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyContract, cellMetaFromAttrs } from '../adapter/portograph';
import { bind, type BindResult } from '../binding/bind';
import { atClock } from '../binding/freshness';
import { buildCard } from '../interact/cardModel';
import { REPORT_KINDS, type ReportEntry } from '../binding/report';
import { validateConfig } from '../model/validate';
import type { CellEntry, CellIndex } from '../types';
import { buildProblems } from '../problems/problems';
import { reportEntrySummary } from '../problems/reportView';
import { useBoundDiagram, type BoundDiagramInputs } from './useBoundDiagram';

vi.mock('../binding/bind', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../binding/bind')>();
  return { ...actual, bind: vi.fn(actual.bind) };
});
vi.mock('../binding/freshness', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../binding/freshness')>();
  return { ...actual, atClock: vi.fn(actual.atClock) };
});
vi.mock('../model/validate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model/validate')>();
  return { ...actual, validateConfig: vi.fn(actual.validateConfig) };
});

const theme = createTheme();
/** The display inputs of the panel: the theme, the variables, the time zone and the Link width option. */
const panel = {
  theme,
  replaceVariables: (text: string) => text,
  timeZone: 'utc',
  linkWidth: { min: 2, max: 10 },
};

/** A cell index as buildCellIndex gives it: the metas after the contract, no DOM. */
function indexOf(): CellIndex {
  const metas = [cellMetaFromAttrs('node-rtr-a', { bind: 'host', key: 'node-rtr-a' }, false)];
  applyContract(metas);
  return new Map(metas.map((meta) => [meta.id, { meta } as CellEntry]));
}

const sample = (at: number): DataFrame => ({
  refId: 'up',
  length: 1,
  fields: [
    { name: 'Time', type: FieldType.time, config: {}, values: [at] },
    { name: 'Value', type: FieldType.number, config: {}, labels: { job: 'node-rtr-a' }, values: [1] },
  ],
});

/** The data of one query `up` with one sample. A relative range ends at "now"; an absolute range ends at its date. */
function panelData(sampleAt: number, rawTo: TimeRange['raw']['to'] = dateTime(120_000)): PanelData {
  const timeRange: TimeRange = { from: dateTime(0), to: dateTime(120_000), raw: { from: dateTime(0), to: rawTo } };
  const request: DataQueryRequest = {
    requestId: 'demo',
    app: CoreApp.Dashboard,
    startTime: 120_000,
    range: timeRange,
    timezone: 'utc',
    scopedVars: {},
    interval: '1m',
    intervalMs: 60_000,
    targets: [{ refId: 'up' }],
  };
  return { state: LoadingState.Done, series: [sample(sampleAt)], timeRange, request };
}

const hostConfig = () => ({ version: 4, classes: { host: { match: { key: 'job' }, status: 'up' } } });

function inputsOf(over: Partial<BoundDiagramInputs> = {}): BoundDiagramInputs {
  return { index: indexOf(), xml: undefined, config: hostConfig(), data: panelData(60_000), ...panel, ...over };
}

beforeEach(() => {
  vi.mocked(bind).mockClear();
  vi.mocked(validateConfig).mockClear();
  vi.mocked(atClock).mockClear();
});

describe('useBoundDiagram', () => {
  it('updates the card title when the XML ends change with the same index', () => {
    const metas = [
      cellMetaFromAttrs('0', { 'pg-schema': '1' }, false),
      ...['a', 'b', 'c'].map((id) =>
        cellMetaFromAttrs(id, { 'pg-kind': 'node', 'pg-id': id, label: id.toUpperCase() }, false)
      ),
      cellMetaFromAttrs(
        'l',
        { 'pg-kind': 'link', 'pg-id': 'l', 'pg-from': 'a', 'pg-to': 'b', bind: 'lan', key: 'node-rtr-a', cap: '1G' },
        true
      ),
    ];
    applyContract(metas);
    const index: CellIndex = new Map(metas.map((meta) => [meta.id, { meta } as CellEntry]));
    const xml = (target: string) =>
      `<mxGraphModel><root><mxCell id="l" edge="1" source="a" target="${target}"/></root></mxGraphModel>`;
    const fixed = inputsOf({
      index,
      xml: xml('b'),
      config: { version: 4, classes: { lan: { match: { key: 'job' }, up: 'up' } } },
    });
    const { result, rerender } = renderHook((inputs: BoundDiagramInputs) => useBoundDiagram(inputs), {
      initialProps: fixed,
    });
    expect(buildCard('l', result.current.bound, result.current.cardContext).title).toBe('A ↔ B');
    rerender({ ...fixed, xml: xml('c') });
    expect(buildCard('l', result.current.bound, result.current.cardContext).title).toBe('A ↔ C');
  });

  it('binds a cell of a valid config and gives a patch with a status', () => {
    const inputs = inputsOf();
    const { result } = renderHook(() => useBoundDiagram(inputs));
    expect(result.current.validated.report).toEqual([]);
    expect(result.current.bound.report).toEqual([]);
    expect([...result.current.patches.keys()]).toEqual(['node-rtr-a']);
    expect(result.current.patches.get('node-rtr-a')?.status).toMatchObject({ state: 'normal' });
    expect(result.current.cardContext.index).toBeDefined();
  });

  it('runs the bind once for equal inputs, and again for a new config object', () => {
    const fixed = inputsOf();
    const { result, rerender } = renderHook((inputs: BoundDiagramInputs) => useBoundDiagram(inputs), {
      initialProps: fixed,
    });
    expect(bind).toHaveBeenCalledTimes(1);
    expect(validateConfig).toHaveBeenCalledTimes(1);
    const first = result.current;

    rerender({ ...fixed });
    expect(bind).toHaveBeenCalledTimes(1);
    expect(validateConfig).toHaveBeenCalledTimes(1);
    expect(result.current.bound).toBe(first.bound);
    expect(result.current.patches).toBe(first.patches);

    rerender({ ...fixed, config: hostConfig() });
    expect(validateConfig).toHaveBeenCalledTimes(2);
    expect(bind).toHaveBeenCalledTimes(2);
    expect(result.current.bound).not.toBe(first.bound);
  });

  it('binds nothing again for a new Link width object with the same widths, and binds again for a new width', () => {
    const tiers = [{ min: 1e9, width: 4 }];
    const fixed = inputsOf({ linkWidth: { min: 2, max: 10, mode: 'capacity', tiers } });
    const { result, rerender } = renderHook((inputs: BoundDiagramInputs) => useBoundDiagram(inputs), {
      initialProps: fixed,
    });
    expect(bind).toHaveBeenCalledTimes(1);
    const first = result.current;

    // a new options object of the panel: the same widths and the same tiers array
    rerender({ ...fixed, linkWidth: { min: 2, max: 10, mode: 'capacity', tiers } });
    expect(bind).toHaveBeenCalledTimes(1);
    expect(result.current.bound).toBe(first.bound);
    expect(result.current.patches).toBe(first.patches);
    expect(result.current.charts).toBe(first.charts);
    expect(result.current.linkWidth).toBe(first.linkWidth);

    rerender({ ...fixed, linkWidth: { min: 3, max: 10, mode: 'capacity', tiers } });
    expect(bind).toHaveBeenCalledTimes(2);
    expect(result.current.bound).not.toBe(first.bound);
    expect(result.current.linkWidth).toEqual({ min: 3, max: 10, mode: 'capacity', tiers });

    // a new tiers array is a new option, also with the same tiers in it
    rerender({ ...fixed, linkWidth: { min: 3, max: 10, mode: 'capacity', tiers: [...tiers] } });
    expect(bind).toHaveBeenCalledTimes(3);
  });

  it('builds the bind context from the panel inputs: the theme, the thresholds, the variables and the widths', () => {
    const replaceVariables = (text: string) => text.replace('$site', 'north');
    const fieldThresholds = { mode: ThresholdsMode.Absolute, steps: [{ value: -Infinity, color: 'green' }] };
    const inputs = inputsOf({ replaceVariables, fieldThresholds, linkWidth: { min: 1, max: 7 } });
    const { result } = renderHook(() => useBoundDiagram(inputs));
    const { ctx } = vi.mocked(bind).mock.calls[0][0];
    expect(ctx.theme).toBe(theme);
    expect(ctx.fieldThresholds).toBe(fieldThresholds);
    expect(ctx.replaceVariables).toBe(replaceVariables);
    expect(ctx.linkWidth).toEqual({ min: 1, max: 7, mode: undefined, tiers: undefined });
    // the card reads the same display inputs, and the diagram
    expect(result.current.cardContext).toEqual({
      theme,
      replaceVariables,
      fieldThresholds,
      index: inputs.index,
      xml: undefined,
      editing: false,
    });
  });

  it('binds again for a new theme, new thresholds, new variables or a new time zone', () => {
    const fixed = inputsOf();
    const { rerender } = renderHook((inputs: BoundDiagramInputs) => useBoundDiagram(inputs), { initialProps: fixed });
    expect(bind).toHaveBeenCalledTimes(1);
    rerender({ ...fixed, theme: createTheme({ colors: { mode: 'light' } }) });
    expect(bind).toHaveBeenCalledTimes(2);
    rerender({ ...fixed, timeZone: 'browser' });
    expect(bind).toHaveBeenCalledTimes(3);
    rerender({ ...fixed, replaceVariables: (text: string) => text });
    expect(bind).toHaveBeenCalledTimes(4);
    rerender({ ...fixed, fieldThresholds: { mode: ThresholdsMode.Absolute, steps: [] } });
    expect(bind).toHaveBeenCalledTimes(5);
    // panel edit changes what a card shows, not what the bind gives
    rerender({ ...fixed, fieldThresholds: undefined, editing: true });
    expect(bind).toHaveBeenCalledTimes(6);
    rerender({ ...fixed, fieldThresholds: undefined, editing: false });
    expect(bind).toHaveBeenCalledTimes(6);
  });

  it('gives the chart regions of the bind', () => {
    const config = {
      version: 4,
      classes: { host: { match: { key: 'job' }, status: 'up', chart: { kind: 'history', query: 'up' } } },
    };
    const { result } = renderHook(() => useBoundDiagram(inputsOf({ config })));
    expect(result.current.charts).toEqual([
      { cellId: 'node-rtr-a', path: 'classes.host.chart', chart: { kind: 'history', query: 'up' } },
    ]);
  });

  describe('on a relative time range', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(100_000);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('turns a status stale after its deadline with no new bind', () => {
      // the sample is at 0 and the interval is 60 s: the "3x" deadline is 180 s
      const inputs = inputsOf({ data: panelData(0, 'now') });
      const { result, rerender } = renderHook(() => useBoundDiagram(inputs));
      expect(result.current.bound.deadlines).toEqual([180_000]);
      expect(result.current.patches.get('node-rtr-a')?.status).toMatchObject({ state: 'normal' });
      // before the deadline the stale pass gives the result of the bind: no copy
      const atBind = vi.mocked(bind).mock.results[0].value as BindResult;
      expect(result.current.bound).toBe(atBind);
      // one timer, for the deadline of the bind
      expect(vi.getTimerCount()).toBe(1);
      const { patches, charts } = result.current;
      const passes = vi.mocked(atClock).mock.calls.length;
      expect(passes).toBeGreaterThan(0);

      // at the deadline the sample is not yet past it
      act(() => {
        vi.advanceTimersByTime(80_000);
      });
      expect(result.current.bound).toBe(atBind);
      expect(result.current.patches).toBe(patches);
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      const patch = result.current.patches.get('node-rtr-a');
      expect(patch?.status).toMatchObject({
        state: 'stale',
        kind: 'stale',
        text: atBind.cells.get('node-rtr-a')?.patch?.status?.text,
      });
      // the one result at the clock: its cell has the patch that the painter gets, and the report of the bind
      expect(result.current.bound.cells.get('node-rtr-a')?.patch).toBe(patch);
      expect(result.current.bound.report).toBe(atBind.report);
      // the result of the bind stays as it was
      expect(atBind.cells.get('node-rtr-a')?.patch?.status).toMatchObject({ state: 'normal' });
      // the tick of the clock ran the stale pass over the cells of the bind, and no bind
      expect(vi.mocked(atClock).mock.calls.length).toBeGreaterThan(passes);
      expect(vi.mocked(atClock).mock.calls.every(([cells]) => cells === atBind.cells)).toBe(true);
      expect(bind).toHaveBeenCalledTimes(1);
      expect(validateConfig).toHaveBeenCalledTimes(1);
      // the chart regions do not depend on the clock
      expect(result.current.charts).toBe(charts);
      // the last deadline is past: no timer is left, and a render with no tick gives the same patches
      expect(vi.getTimerCount()).toBe(0);
      const shown = result.current.patches;
      rerender();
      expect(result.current.patches).toBe(shown);
      expect(bind).toHaveBeenCalledTimes(1);
    });

    it('applies a deadline that is already past at the mount, with no timer', () => {
      vi.setSystemTime(200_000);
      const inputs = inputsOf({ data: panelData(0, 'now') });
      const { result } = renderHook(() => useBoundDiagram(inputs));
      expect(result.current.patches.get('node-rtr-a')?.status).toMatchObject({ state: 'stale' });
      expect(vi.getTimerCount()).toBe(0);
      expect(bind).toHaveBeenCalledTimes(1);
    });

    it('takes the deadline of new data and releases the timer of the old data and of the unmount', () => {
      const first = inputsOf({ data: panelData(0, 'now') });
      const { result, rerender, unmount } = renderHook((inputs: BoundDiagramInputs) => useBoundDiagram(inputs), {
        initialProps: first,
      });
      expect(vi.getTimerCount()).toBe(1);
      // a newer sample: the deadline moves from 180 s to 270 s
      rerender({ ...first, data: panelData(90_000, 'now') });
      expect(result.current.bound.deadlines).toEqual([270_000]);
      expect(vi.getTimerCount()).toBe(1);
      act(() => {
        vi.advanceTimersByTime(100_000);
      });
      // 200 s: past the old deadline, before the new one
      expect(result.current.patches.get('node-rtr-a')?.status).toMatchObject({ state: 'normal' });
      expect(vi.getTimerCount()).toBe(1);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('gives a version schema error and no patch for a config of version 3', () => {
    const inputs = inputsOf({ config: { version: 3, classes: {} } });
    const { result } = renderHook(() => useBoundDiagram(inputs));
    expect(result.current.validated.report).toEqual([
      { kind: 'schema', path: 'version', message: 'Invalid literal value, expected 4' },
    ]);
    expect(result.current.bound.report).toEqual(result.current.validated.report);
    expect(result.current.patches.size).toBe(0);
  });

  describe('settled refIds across partial first load and refresh', () => {
    const twoCellIndex = (): CellIndex => {
      const metas = [
        cellMetaFromAttrs('node-a', { bind: 'hostA', key: 'node-a' }, false),
        cellMetaFromAttrs('node-b', { bind: 'hostB', key: 'node-b' }, false),
      ];
      applyContract(metas);
      return new Map(metas.map((meta) => [meta.id, { meta } as CellEntry]));
    };

    const twoQueryConfig = () => ({
      version: 4,
      classes: {
        hostA: { match: { key: 'job' }, status: 'A' },
        hostB: {
          match: { key: 'job' },
          status: 'B',
          missing: 'down',
          rows: [{ kind: 'value', label: 'Status B', query: 'B' }],
        },
      },
    });

    const frameFor = (refId: string, job: string): DataFrame => ({
      refId,
      length: 1,
      fields: [
        { name: 'Time', type: FieldType.time, config: {}, values: [60_000] },
        { name: 'Value', type: FieldType.number, config: {}, labels: { job }, values: [1] },
      ],
    });

    const twoQueryData = (state: LoadingState, series: DataFrame[]): PanelData => {
      const timeRange: TimeRange = {
        from: dateTime(0),
        to: dateTime(120_000),
        raw: { from: dateTime(0), to: dateTime(120_000) },
      };
      const request: DataQueryRequest = {
        requestId: 'mixed',
        app: CoreApp.Dashboard,
        startTime: 120_000,
        range: timeRange,
        timezone: 'utc',
        scopedVars: {},
        interval: '1m',
        intervalMs: 60_000,
        targets: [{ refId: 'A' }, { refId: 'B' }],
      };
      return { state, series, timeRange, request };
    };

    const problemsOf = (
      current: ReturnType<typeof useBoundDiagram>,
      index: CellIndex,
      data: PanelData,
      editing = false
    ) =>
      buildProblems({
        bound: current.bound,
        config: current.validated.parsed.config,
        data,
        index,
        editing,
        showData: true,
        queryInfo: (refId) => ({ refId, datasource: '', datasourceKind: 'panel' }),
      });

    it('(a) first load partial Loading (frames of A only, B unsettled): B stays loading with no problem', () => {
      const index = twoCellIndex();
      const config = twoQueryConfig();
      const partial = twoQueryData(LoadingState.Loading, [frameFor('A', 'node-a')]);
      const { result } = renderHook(() => useBoundDiagram({ index, xml: undefined, config, data: partial, ...panel }));

      expect(result.current.patches.get('node-a')?.status).toMatchObject({ state: 'normal' });
      expect(result.current.patches.get('node-b')?.status).toMatchObject({
        state: 'missing',
        kind: 'loading',
        reason: 'Loading data',
      });
      expect(result.current.bound.report.filter((e) => e.kind === 'no-series')).toEqual([]);
      expect(problemsOf(result.current, index, partial, false)).toEqual([]);
      expect(problemsOf(result.current, index, partial, true)).toEqual([]);
      const card = buildCard('node-b', result.current.bound, result.current.cardContext);
      expect(card.rows.find((r) => r.kind === 'value')?.text).toBe('Loading data');
    });

    it('(b) refresh Loading with no frames for settled refId B keeps its last empty result and problem without flicker', () => {
      const index = twoCellIndex();
      const config = twoQueryConfig();
      const doneEmptyB = twoQueryData(LoadingState.Done, [frameFor('A', 'node-a')]);
      const { result, rerender } = renderHook((inputs: BoundDiagramInputs) => useBoundDiagram(inputs), {
        initialProps: { index, xml: undefined, config, data: doneEmptyB, ...panel },
      });

      expect(result.current.patches.get('node-b')?.status).toMatchObject({
        state: 'down',
        kind: 'no-data-down',
      });
      expect(problemsOf(result.current, index, doneEmptyB, false).map((p) => p.summary)).toEqual([
        '1 cell is down (no data): query B',
      ]);

      // Refresh starts: Grafana keeps A's last frame and sends no frame for B.
      const refreshWithA = twoQueryData(LoadingState.Loading, [frameFor('A', 'node-a')]);
      rerender({ index, xml: undefined, config, data: refreshWithA, ...panel });

      expect(result.current.patches.get('node-b')?.status).toMatchObject({
        state: 'down',
        kind: 'no-data-down',
      });
      expect(problemsOf(result.current, index, refreshWithA, false).map((p) => p.summary)).toEqual([
        '1 cell is down (no data): query B',
      ]);
      expect(result.current.bound.report.filter((e) => e.kind === 'no-series' && e.refId === 'B')).toHaveLength(2);
      const card = buildCard('node-b', result.current.bound, result.current.cardContext);
      expect(card.rows.find((r) => r.kind === 'value')?.text).toBe('No data');

      // When every query was empty on Done (`data.series` is empty), a refresh with `series: []` keeps both settled problems.
      const doneAllEmpty = twoQueryData(LoadingState.Done, []);
      rerender({ index, xml: undefined, config, data: doneAllEmpty, ...panel });
      const refreshAllEmpty = twoQueryData(LoadingState.Loading, []);
      rerender({ index, xml: undefined, config, data: refreshAllEmpty, ...panel });
      expect(result.current.patches.get('node-b')?.status).toMatchObject({
        state: 'down',
        kind: 'no-data-down',
      });
      expect(problemsOf(result.current, index, refreshAllEmpty, false).map((p) => p.summary)).toEqual([
        '1 cell is down (no data): query B',
        '1 cell has no data: query A',
      ]);
    });

    it('(c) a settled refId that returns no data after a refresh ends (Done) shows its no-data problem', () => {
      const index = twoCellIndex();
      const config = twoQueryConfig();
      const initialDone = twoQueryData(LoadingState.Done, [frameFor('A', 'node-a'), frameFor('B', 'node-b')]);
      const { result, rerender } = renderHook((inputs: BoundDiagramInputs) => useBoundDiagram(inputs), {
        initialProps: { index, xml: undefined, config, data: initialDone, ...panel },
      });

      expect(result.current.patches.get('node-b')?.status).toMatchObject({ state: 'normal' });
      expect(problemsOf(result.current, index, initialDone, false)).toEqual([]);

      // During refresh, cached frame of B keeps it normal.
      const refreshing = twoQueryData(LoadingState.Loading, [frameFor('A', 'node-a'), frameFor('B', 'node-b')]);
      rerender({ index, xml: undefined, config, data: refreshing, ...panel });
      expect(result.current.patches.get('node-b')?.status).toMatchObject({ state: 'normal' });
      expect(problemsOf(result.current, index, refreshing, false)).toEqual([]);

      // Refresh ends with no frames for B: no-data problem now appears.
      const doneNoB = twoQueryData(LoadingState.Done, [frameFor('A', 'node-a')]);
      rerender({ index, xml: undefined, config, data: doneNoB, ...panel });
      expect(result.current.patches.get('node-b')?.status).toMatchObject({
        state: 'down',
        kind: 'no-data-down',
      });
      expect(problemsOf(result.current, index, doneNoB, false).map((p) => p.summary)).toEqual([
        '1 cell is down (no data): query B',
      ]);
    });

    it('(d) removing query B drops it from settled so a re-added query B counts as a first load again', () => {
      const index = twoCellIndex();
      const config = twoQueryConfig();
      const withTargets = (state: LoadingState, series: DataFrame[], refIds: string[]): PanelData => {
        const base = twoQueryData(state, series);
        return {
          ...base,
          request: { ...base.request!, targets: refIds.map((refId) => ({ refId })) },
        };
      };

      // Initial Done with A and B settled (B empty).
      const initialDone = withTargets(LoadingState.Done, [frameFor('A', 'node-a')], ['A', 'B']);
      const { result, rerender } = renderHook((inputs: BoundDiagramInputs) => useBoundDiagram(inputs), {
        initialProps: { index, xml: undefined, config, data: initialDone, ...panel },
      });
      expect(result.current.patches.get('node-b')?.status).toMatchObject({
        state: 'down',
        kind: 'no-data-down',
      });

      // Query B is removed from the panel request.
      const withoutB = withTargets(LoadingState.Done, [frameFor('A', 'node-a')], ['A']);
      rerender({ index, xml: undefined, config, data: withoutB, ...panel });

      // Query B is added back and starts its first load while A's cached frame is present.
      const readdedLoading = withTargets(LoadingState.Loading, [frameFor('A', 'node-a')], ['A', 'B']);
      rerender({ index, xml: undefined, config, data: readdedLoading, ...panel });

      expect(result.current.patches.get('node-b')?.status).toMatchObject({
        state: 'missing',
        kind: 'loading',
        reason: 'Loading data',
      });
      expect(problemsOf(result.current, index, readdedLoading, false)).toEqual([]);
    });
  });
});

describe('reportEntrySummary', () => {
  const samples: Record<ReportEntry['kind'], ReportEntry> = {
    'unmeasured-link': { kind: 'unmeasured-link', cls: 'link', attrs: ['key', 'port'], cellIds: ['l'] },
    'end-ambiguous': { kind: 'end-ambiguous', cls: 'link', cellIds: ['l'] },
    schema: { kind: 'schema', path: 'classes.host', message: 'Unknown key' },
    yaml: { kind: 'yaml', line: 3, message: 'Bad indent' },
    'class-no-match': { kind: 'class-no-match', cls: 'base', cellIds: ['node-rtr-a'] },
    'class-cycle': { kind: 'class-cycle', cls: 'host' },
    'class-unknown-parent': { kind: 'class-unknown-parent', cls: 'host' },
    'class-invalid-parent': { kind: 'class-invalid-parent', cls: 'host' },
    'unknown-ref': { kind: 'unknown-ref', cls: 'host', path: 'classes.host.status', refId: 'up' },
    'unknown-class': { kind: 'unknown-class', cellIds: ['node-rtr-a'], bind: 'nope' },
    'unknown-override': { kind: 'unknown-override', cellId: 'node-rtr-a' },
    'missing-attr': {
      kind: 'missing-attr',
      cls: 'host',
      path: 'classes.host.match',
      attr: 'job',
      cellIds: ['node-rtr-a'],
    },
    'matcher-error': {
      kind: 'matcher-error',
      cls: 'host',
      path: 'classes.host.match',
      text: '/(/',
      message: 'Bad pattern',
      cellIds: ['node-rtr-a'],
    },
    'template-unresolved': {
      kind: 'template-unresolved',
      cls: 'host',
      path: 'classes.host.url',
      cellIds: ['node-rtr-a'],
    },
    'query-unavailable': { kind: 'query-unavailable', refId: 'up', state: 'error', message: 'Timeout' },
    'no-series': { kind: 'no-series', cls: 'host', use: 'status', cellIds: ['node-rtr-a'] },
    'many-series': { kind: 'many-series', cls: 'host', use: 'status', cells: [{ id: 'node-rtr-a', count: 2 }] },
    'orphan-series': { kind: 'orphan-series', refId: 'up', labels: [{ job: 'wan1' }], more: 0 },
    'many-fields': { kind: 'many-fields', refId: 'up', message: 'Two value fields' },
    'invalid-series': { kind: 'invalid-series', refId: 'up', message: 'No time field' },
    'duplicate-series': { kind: 'duplicate-series', refId: 'up', labels: { job: 'wan1' } },
    'unit-mismatch': {
      kind: 'unit-mismatch',
      cls: 'link',
      use: 'status',
      units: ['bps', 's'],
      cellIds: ['node-rtr-a'],
    },
    'capacity-fallback': { kind: 'capacity-fallback', cls: 'link', reason: 'No unit', cellIds: ['node-rtr-a'] },
    'bad-cap': { kind: 'bad-cap', attr: 'cap', value: 'fast', cellIds: ['node-rtr-a'] },
    'cap-conflict': { kind: 'cap-conflict', cap: '1G', capacity: '2G', cellIds: ['node-rtr-a'] },
    'no-edge-ends': { kind: 'no-edge-ends', reason: 'compressed page', cellIds: ['node-rtr-a'] },
    'unused-field': { kind: 'unused-field', cls: 'host', field: 'up', cellIds: ['node-rtr-a'] },
    'class-no-cells': { kind: 'class-no-cells', cls: 'host' },
  };

  it.each(REPORT_KINDS)('gives one non-empty line for the kind %s', (kind) => {
    const line = reportEntrySummary(samples[kind]);
    expect(line.trim()).not.toBe('');
    expect(line).not.toContain('\n');
  });

  it('names the attribute that does not parse in bad-cap', () => {
    expect(reportEntrySummary({ kind: 'bad-cap', attr: 'capacity', value: 'abc', cellIds: ['l'] })).toBe(
      'Link speed capacity="abc" is not valid (1 cell)'
    );
    expect(reportEntrySummary({ kind: 'bad-cap', attr: 'cap', value: 'abc', cellIds: ['l'] })).toBe(
      'Link speed cap="abc" is not valid (1 cell)'
    );
  });

  it('words cap-conflict with singular/plural count', () => {
    expect(reportEntrySummary({ kind: 'cap-conflict', cap: '1G', capacity: '2G', cellIds: ['l'] })).toBe(
      '1 cell has two different link speeds'
    );
  });

  it('has a sample for each report kind', () => {
    expect(Object.keys(samples).sort()).toEqual([...REPORT_KINDS].sort());
  });
});
