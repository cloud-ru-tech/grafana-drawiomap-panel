import {
  CoreApp,
  createTheme,
  dateTime,
  FieldType,
  LoadingState,
  ThresholdsMode,
  type DataFrame,
  type DataQueryRequest,
  type Field,
  type FieldConfig,
  type Labels,
  type PanelData,
} from '@grafana/data';
import { describe, expect, it } from 'vitest';
import { applyContract, cellMetaFromAttrs } from '../adapter/portograph';
import { bind } from '../binding/bind';
import { boundRecord, plain, seriesByPath } from '../binding/boundTestKit';
import { bindContextFor } from '../binding/context';
import { validateConfig } from '../config/validate';
import { anyRows } from '../rows/rowTestKit';
import type { CellEntry, CellIndex, CellMeta } from '../types';
import { buildCard, type CardContext } from './cardModel';

// A wide frame (one time column, many numeric fields) and its split frames (one frame for each numeric field) hold
// the same data. The panel must show the same thing for both: the status, the directions of a link, the reductions
// and the histories. Each test builds the shapes from one data set and compares what the panel reads from the bind.

const theme = createTheme();
const bindCtx = bindContextFor({ theme, replaceVariables: (s) => s, timeZone: 'utc', linkWidth: { min: 2, max: 10 } });
const T = [0, 60_000, 120_000];

/** One series of the data set. */
interface Sample {
  refId: string;
  labels: Labels;
  values: Array<number | null>;
  config?: FieldConfig;
  name?: string;
}

const thresholdsAt = (value: number): FieldConfig => ({
  thresholds: {
    mode: ThresholdsMode.Absolute,
    steps: [
      { value: -Infinity, color: 'green' },
      { value, color: 'red' },
    ],
  },
});

const DEVICES = ['device-0', 'device-1', 'device-2'];

const DATA: Sample[] = [
  // status: device-1 is critical by its own thresholds (60 is below 80, the step of the others)
  { refId: 'health', labels: { device: 'device-0' }, values: [1, 1, 60], config: thresholdsAt(80) },
  { refId: 'health', labels: { device: 'device-1' }, values: [1, 1, 60], config: thresholdsAt(50) },
  { refId: 'health', labels: { device: 'device-2' }, values: [90, 1, null], config: thresholdsAt(80) },
  // two series for each device, with null gaps: a history of two lines, and a reduction across the two
  ...DEVICES.flatMap((device, i): Sample[] => [
    { refId: 'cpu', labels: { device, core: '0' }, values: [10 + i, null, 30 + i], config: { unit: 'percent' } },
    { refId: 'cpu', labels: { device, core: '1' }, values: [null, 50 + i, null], config: { unit: 'percent' } },
  ]),
  // fields with no labels and different names: each name is a series
  { refId: 'site', labels: {}, values: [1, 2, 3], name: 'power', config: { unit: 'watt' } },
  { refId: 'site', labels: {}, values: [4, null, 6], name: 'load', config: { unit: 'watt' } },
  // a link direction with two series (a sum) and one with one series; the down direction has a gap at the end
  {
    refId: 'tx',
    labels: { device: 'device-0', port: '1', queue: 'a' },
    values: [1e6, 2e6, 3e6],
    config: { unit: 'bps' },
  },
  {
    refId: 'tx',
    labels: { device: 'device-0', port: '1', queue: 'b' },
    values: [1e6, null, 5e6],
    config: { unit: 'bps' },
  },
  { refId: 'tx', labels: { device: 'device-1', port: '2' }, values: [null, 4e7, 6e7], config: { unit: 'bps' } },
  { refId: 'rx', labels: { device: 'device-0', port: '1' }, values: [7e6, 8e6, null], config: { unit: 'bps' } },
  { refId: 'rx', labels: { device: 'device-1', port: '2' }, values: [1e6, 1e6, 2e6], config: { unit: 'Bps' } },
  { refId: 'speed', labels: { device: 'device-0', port: '1' }, values: [1e8, 1e8, 1e8], config: { unit: 'bps' } },
  { refId: 'speed', labels: { device: 'device-1', port: '2' }, values: [1e9, 1e9, 1e9], config: { unit: 'bps' } },
];

const field = (sample: Sample): Field => ({
  name: sample.name ?? 'Value',
  type: FieldType.number,
  config: sample.config ?? {},
  labels: sample.labels,
  values: [...sample.values],
});
const timeField = (): Field => ({ name: 'Time', type: FieldType.time, config: {}, values: [...T] });
const frameOf = (refId: string, samples: Sample[]): DataFrame => ({
  refId,
  length: T.length,
  fields: [timeField(), ...samples.map(field)],
});
const refIdsOf = (data: Sample[]) => [...new Set(data.map((s) => s.refId))];

/** One frame for each series: the shape of "Prepare time series", "Multi-frame time series". */
const splitFrames = (data: Sample[]) => data.map((sample) => frameOf(sample.refId, [sample]));
/** One frame for each refId: its series are the numeric fields, and they share the time column. */
const wideFrames = (data: Sample[]) =>
  refIdsOf(data).map((refId) =>
    frameOf(
      refId,
      data.filter((s) => s.refId === refId)
    )
  );
/** The first two series of each refId in one wide frame, each other series in its own frame. */
const mixedFrames = (data: Sample[]) =>
  refIdsOf(data).flatMap((refId) => {
    const own = data.filter((s) => s.refId === refId);
    return [frameOf(refId, own.slice(0, 2)), ...own.slice(2).map((sample) => frameOf(refId, [sample]))];
  });

const CONFIG = {
  version: 4,
  classes: {
    device: {
      match: { key: 'device' },
      status: 'health',
      text: { query: 'cpu', reduce: 'max' },
      rows: [
        { kind: 'history', query: 'cpu', label: 'Load' },
        { kind: 'value', query: 'cpu', reduce: 'mean', label: 'Mean load' },
        { kind: 'value', query: 'cpu', label: 'Load now' },
        { kind: 'history', query: 'health' },
      ],
    },
    // an absent label is the empty string: the empty `key` of the cell selects the series with no label `site`
    site: {
      match: { key: 'site' },
      rows: [
        { kind: 'history', query: 'site' },
        { kind: 'value', query: 'site', reduce: 'sum' },
      ],
    },
    lan: {
      match: { key: 'device', port: 'port' },
      up: 'tx',
      down: 'rx',
      capacity: 'speed',
      linkLabel: 'percent',
      rows: [
        { kind: 'updown', up: 'tx', down: 'rx', label: 'Traffic' },
        { kind: 'history', query: 'tx' },
      ],
    },
  },
};

type Cell = [id: string, attrs: Record<string, string>, isEdge?: boolean];
const CELLS: Cell[] = [
  ...DEVICES.map((device): Cell => [device, { bind: 'device', key: device }]),
  ['site', { bind: 'site', key: '' }],
  ['link-0', { bind: 'lan', key: 'device-0', port: '1' }, true],
  ['link-1', { bind: 'lan', key: 'device-1', port: '2' }, true],
];

function indexOf(cells: Cell[]): CellIndex {
  const metas: CellMeta[] = cells.map(([id, attrs, isEdge]) => cellMetaFromAttrs(id, attrs, isEdge ?? false));
  applyContract(metas);
  return new Map(metas.map((meta) => [meta.id, { meta } as CellEntry]));
}

function panelData(series: DataFrame[]): PanelData {
  const timeRange = { from: dateTime(0), to: dateTime(120_000), raw: { from: dateTime(0), to: dateTime(120_000) } };
  const request: DataQueryRequest = {
    requestId: 'demo',
    app: CoreApp.Dashboard,
    startTime: 120_000,
    range: timeRange,
    timezone: 'utc',
    scopedVars: {},
    interval: '1m',
    intervalMs: 60_000,
    targets: [...new Set(series.map((f) => f.refId!))].map((refId) => ({ refId })),
  };
  return { state: LoadingState.Done, series, timeRange, request };
}

/** What the panel reads from a bind of the frames: the patches, the selected series, the report and the cards. */
function consumed(frames: DataFrame[], config: unknown = CONFIG, cells = CELLS) {
  const index = indexOf(cells);
  const bound = bind({ index, validated: validateConfig(config), data: panelData(frames), ctx: bindCtx });
  const cardCtx: CardContext = { theme, replaceVariables: (s) => s, index };
  const cards = new Map(cells.map(([id]) => [id, anyRows(buildCard(id, bound, cardCtx))]));
  return {
    bound,
    cards,
    /** plain data, with no field object and no place of a field in the result: the two shapes must give it equal */
    seen: {
      record: boundRecord(bound),
      report: bound.report,
      series: cells.map(([id]) => [
        id,
        [...(seriesByPath(bound, id) ?? [])].map(([path, series]) => [
          path,
          series.map((s) => ({
            refId: s.refId,
            labels: s.labels,
            name: s.field.name,
            config: s.field.config,
            times: s.times,
            values: s.values,
          })),
        ]),
      ]),
      cards: cells.map(([id]) => [
        id,
        plain(cards.get(id)),
        // a function of a row does not go to plain data: its text for one value does
        cards.get(id)!.rows.map((row) => row.format?.(1234.5)),
      ]),
    },
  };
}

const patchOf = (result: ReturnType<typeof consumed>, id: string) => result.bound.cells.get(id)!.patch!;
const rowOf = (result: ReturnType<typeof consumed>, id: string, title: string) =>
  result.cards.get(id)!.rows.find((row) => row.title === title)!;

describe('a wide frame and its split frames', () => {
  const split = consumed(splitFrames(DATA));

  it.each([
    ['one wide frame for each refId', wideFrames],
    ['a wide frame and single frames for one refId', mixedFrames],
  ])('give the same patches, series, report and cards: %s', (_name, shape) => {
    expect(consumed(shape(DATA)).seen).toEqual(split.seen);
  });

  describe.each([
    ['split frames', splitFrames],
    ['wide frames', wideFrames],
  ])('%s', (_name, shape) => {
    const result = consumed(shape(DATA));

    it('report no fault of the frames: only the uses that expect one series and get more', () => {
      expect(result.bound.report.map((entry) => [entry.kind, 'use' in entry && entry.use])).toEqual([
        ['many-series', 'classes.device.rows[2]'],
        ['many-series', 'classes.lan.rows[0].a2b'],
        ['many-series', 'classes.lan.up'],
      ]);
    });

    it('give each cell the status of its own field, with the thresholds of that field', () => {
      expect(DEVICES.map((id) => [patchOf(result, id).status?.state, patchOf(result, id).status?.value])).toEqual([
        ['normal', 60],
        ['critical', 60],
        // the last value that is not null
        ['normal', 1],
      ]);
    });

    it('reduce the series of a cell: the text, a value row and a row with no reduce', () => {
      expect(DEVICES.map((id) => patchOf(result, id).text?.text)).toEqual(['50%', '51%', '52%']);
      expect(DEVICES.map((id) => rowOf(result, id, 'Mean load').text)).toEqual(['40%', '41%', '42%']);
      expect(rowOf(result, 'device-0', 'Load now').text).toBe('50%');
    });

    it('draw one history line for each field, with the null gaps', () => {
      const load = rowOf(result, 'device-1', 'Load');
      expect(load.lines?.map((line) => [line.label, line.times, line.values])).toEqual([
        ['0', T, [11, null, 31]],
        ['1', T, [null, 51, null]],
      ]);
      expect(load.more).toBe(0);
    });

    it('give each field name a series when the fields have no labels', () => {
      const [history, value] = result.cards.get('site')!.rows;
      expect(history.lines?.map((line) => [line.label, line.values])).toEqual([
        ['power', [1, 2, 3]],
        ['load', [4, null, 6]],
      ]);
      expect(value.text).toBe('9 W');
    });

    it('give each direction of a link its series: a sum of two, a gap at the end, a unit conversion', () => {
      const first = patchOf(result, 'link-0').link!;
      expect(first.a2b).toMatchObject({
        status: 'ok',
        value: 8e6,
        percent: 8,
        capacity: 1e8,
        capacitySource: 'series',
      });
      expect(first.b2a).toMatchObject({ status: 'ok', value: 8e6, percent: 8 });
      const second = patchOf(result, 'link-1').link!;
      expect(second.a2b).toMatchObject({ status: 'ok', value: 6e7, percent: 6, capacity: 1e9 });
      // 2 MB/s is 16 Mbit/s
      expect(second.b2a).toMatchObject({ status: 'ok', value: 2e6, percent: 1.6 });
      const traffic = rowOf(result, 'link-0', 'Traffic');
      expect(traffic.directions?.map((d) => [d.direction, d.history.state])).toEqual([
        ['up', 'ready'],
        ['down', 'ready'],
      ]);
    });
  });

  it('keep the valid fields when one field of a wide frame fails its checks, as the split frames do', () => {
    const broken = DATA.map((sample) =>
      sample.refId === 'health' && sample.labels.device === 'device-1' ? { ...sample, values: [1, NaN, 60] } : sample
    );
    const wide = consumed(wideFrames(broken));
    expect(wide.seen).toEqual(consumed(splitFrames(broken)).seen);
    expect(wide.bound.report.filter((entry) => entry.kind === 'invalid-series')).toEqual([
      { kind: 'invalid-series', refId: 'health', message: 'The values must be valid numbers or empty.' },
    ]);
    expect(DEVICES.map((id) => patchOf(wide, id).status?.state)).toEqual(['normal', 'missing', 'normal']);
  });

  it('report duplicate-series for two fields of one frame with equal labels and an equal name, as two frames do', () => {
    const twice = [
      ...DATA,
      { refId: 'health', labels: { device: 'device-0' }, values: [1, 1, 95], config: thresholdsAt(80) },
    ];
    const wide = consumed(wideFrames(twice));
    expect(wide.seen).toEqual(consumed(splitFrames(twice)).seen);
    expect(wide.bound.report.filter((entry) => entry.kind === 'duplicate-series')).toEqual([
      { kind: 'duplicate-series', refId: 'health', labels: { device: 'device-0' } },
    ]);
    // the later field wins
    expect(patchOf(wide, 'device-0').status).toMatchObject({ state: 'critical', value: 95 });
  });
});
