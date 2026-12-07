import {
  CoreApp,
  createTheme,
  dateTime,
  FieldType,
  LoadingState,
  type DataFrame,
  type DataQueryError,
  type FieldConfig,
  type Labels,
  type PanelData,
  type TimeRange,
} from '@grafana/data';
import { describe, expect, it } from 'vitest';
import { applyContract, cellMetaFromAttrs } from '../adapter/portograph';
import { validateConfig } from '../config/validate';
import type { CellEntry, CellIndex, CellMeta } from '../types';
import { bind } from './bind';
import { bindContextFor } from './context';
import { boundRecord, plain } from './boundTestKit';
import { buildCard } from '../interact/cardModel';
import { chartRow } from '../rows/rowModel';
import { chartUses } from './chartUses';

/**
 * The pin of the bind output: one diagram with many faults at once. The order of the report entries is part of the
 * interface (the match report shows them in this order), and so is the order of the cells in each entry. The other
 * snapshots hold what each cell and each use got, and the card and the chart region that read it.
 */
const theme = createTheme();
const ctx = bindContextFor({ theme, replaceVariables: (s) => s, timeZone: 'utc', linkWidth: { min: 2, max: 10 } });
const T = [0, 60_000, 120_000];

type Cell = [id: string, attrs: Record<string, string>, isEdge?: boolean];

function indexOf(cells: Cell[]): CellIndex {
  const metas: CellMeta[] = cells.map(([id, attrs, isEdge]) => cellMetaFromAttrs(id, attrs, isEdge ?? false));
  applyContract(metas);
  return new Map(metas.map((meta) => [meta.id, { meta } as CellEntry]));
}

function frame(refId: string, labels: Labels, values: Array<number | null> = [1], config: FieldConfig = {}): DataFrame {
  return {
    refId,
    length: values.length,
    fields: [
      { name: 'Time', type: FieldType.time, config: {}, values: T.slice(T.length - values.length) },
      { name: 'Value', type: FieldType.number, config, labels, values },
    ],
  };
}

const CONFIG = {
  version: 4,
  freshness: '1m',
  classes: {
    base: { status: 'up' },
    host: {
      match: { key: 'job' },
      status: 'up',
      text: { query: 'temp' },
      url: 'https://grafana.example.net/d/abc?site=${site}&zone=${labels.zone}',
      urlTitle: 'Open ${key} (${value})',
      up: 'tx',
      rows: [
        { kind: 'metadata', label: 'Site', text: '${site}', url: '/d/site?rack=${rack}' },
        { kind: 'history', query: 'cpu', url: '/d/cpu?host=${key}' },
        { kind: 'value', query: 'mem' },
        { kind: 'drilldown', label: 'Logs of ${key}', url: '/explore?host=${key}&pod=${pod}' },
        { kind: 'value', query: 'gone' },
        { kind: 'value', query: 'idle' },
      ],
    },
    sw: { extends: 'host', match: { key: 'job=~"${key}["' } },
    lan: {
      match: { key: 'name', port: 'device' },
      status: 'oper',
      up: 'tx',
      down: 'rx',
      capacity: 'speed',
      chart: { kind: 'updown', up: 'tx', down: 'rx' },
      rows: [{ kind: 'updown', label: 'Traffic', up: 'tx', down: 'rx' }],
    },
    spare: { match: { key: 'job' }, status: 'up' },
  },
  overrides: {
    ghost: { status: 'up' },
    h4: { text: { query: 'temp', reduce: 'sum' } },
  },
};

const CELLS: Cell[] = [
  ['h1', { bind: 'host', key: 'a', site: 'north', rack: 'r1', pod: 'p1' }],
  ['h2', { bind: 'host', key: 'b', site: 'south' }],
  ['h3', { bind: 'host' }],
  ['h4', { bind: 'host', key: 'd', site: 'east', rack: 'r4', pod: 'p4' }],
  ['x1', { bind: 'nope' }],
  ['x2', { bind: 'base', key: 'a' }],
  ['s1', { bind: 'sw', key: 'a' }],
  ['plain', { key: 'a' }],
  ['n1', { key: 'sw-a' }],
  ['p1', { port: '1' }],
  ['n2', { key: 'sw-b' }],
  ['p2', { port: '2' }],
  ['n3', {}],
  ['l1', { bind: 'lan' }, true],
  ['l2', { bind: 'lan', cap: 'abc' }, true],
  ['l3', { bind: 'lan', key: 'sw-c', port: '3', cap: '1G', capacity: '2G' }, true],
  ['l4', { bind: 'lan' }, true],
  ['l5', { bind: 'lan' }, true],
];

const XML =
  '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
  '<mxCell id="n1" parent="1"/><mxCell id="p1" parent="n1"/>' +
  '<mxCell id="n2" parent="1"/><mxCell id="p2" parent="n2"/>' +
  '<mxCell id="n3" parent="1"/>' +
  '<mxCell id="l1" parent="1" edge="1" source="p1" target="p2"/>' +
  '<mxCell id="l2" parent="1" edge="1" source="p1" target="n3"/>' +
  '<mxCell id="l3" parent="1" edge="1" source="n3" target="n3"/>' +
  '<mxCell id="l4" parent="1" edge="1" source="n3" target="n3"/>' +
  '<mxCell id="l5" parent="1" edge="1" source="p2" target="p1"/>' +
  '</root></mxGraphModel>';

const FRAMES: DataFrame[] = [
  frame('up', { job: 'a', zone: 'z1' }, [1, 1, 1]),
  frame('up', { job: 'd', zone: 'z1' }, [1, 1, 0]),
  frame('up', { job: 'd', zone: 'z2' }, [1, 1, 1]),
  frame('up', { job: 'orphan' }, [1]),
  frame('temp', { job: 'a' }, [40, 41, 42], { unit: 'celsius' }),
  frame('temp', { job: 'a', sensor: 'two' }, [50, 51, 52], { unit: 'celsius' }),
  frame('temp', { job: 'd' }, [30, 31, 32], { unit: 'celsius' }),
  frame('temp', { job: 'd', sensor: 'two' }, [33, 34, 35], { unit: 'celsius' }),
  frame('cpu', { job: 'a' }, [10, 20, 30], { unit: 'percent' }),
  frame('mem', { job: 'a' }, [1, 2, 3], { unit: 'bps' }),
  frame('mem', { job: 'a', kind: 'swap' }, [4, 5, 6], { unit: 'percent' }),
  frame('mem', { job: 'd' }, [7, 8, 9], { unit: 'bytes' }),
  frame('oper', { name: 'sw-a', device: '1' }, [1, 1, 1]),
  frame('tx', { name: 'sw-a', device: '1' }, [1e6, 2e6, 3e6], { unit: 'bps' }),
  frame('rx', { name: 'sw-a', device: '1' }, [4e6, 5e6, 6e6], { unit: 'Bps' }),
  frame('tx', { name: 'sw-c', device: '3' }, [1e6, 2e6, 3e6], { unit: 'bps' }),
  frame('rx', { name: 'sw-c', device: '3' }, [4, 5, 6], { unit: 'percent' }),
  frame('speed', { name: 'sw-a', device: '1' }, [0]),
];

function panelData(timeRange: TimeRange, state: LoadingState, errors?: DataQueryError[]): PanelData {
  const refIds = ['up', 'temp', 'cpu', 'mem', 'oper', 'tx', 'rx', 'speed', 'idle'];
  return {
    state,
    series: FRAMES,
    timeRange,
    errors,
    request: {
      requestId: 'demo',
      app: CoreApp.Dashboard,
      startTime: 120_000,
      range: timeRange,
      timezone: 'utc',
      scopedVars: {},
      interval: '1m',
      intervalMs: 60_000,
      targets: refIds.map((refId) => ({ refId })),
    },
  };
}

const absolute: TimeRange = {
  from: dateTime(0),
  to: dateTime(120_000),
  raw: { from: dateTime(0), to: dateTime(120_000) },
};
const relative: TimeRange = { from: dateTime(0), to: dateTime(120_000), raw: { from: 'now-2m', to: 'now' } };

describe('the bind of a diagram with many faults', () => {
  const cases: Array<[string, TimeRange, LoadingState, DataQueryError[] | undefined]> = [
    ['an absolute range', absolute, LoadingState.Done, undefined],
    ['a relative range', relative, LoadingState.Done, undefined],
    ['a refresh', relative, LoadingState.Loading, undefined],
    ['a failed query', absolute, LoadingState.Error, [{ refId: 'cpu', message: 'boom' }]],
  ];
  const bound = (timeRange: TimeRange, state: LoadingState, errors?: DataQueryError[]) => {
    const validated = validateConfig(CONFIG);
    expect(validated.report).toEqual([]);
    const index = indexOf(CELLS);
    return { index, result: bind({ index, xml: XML, validated, data: panelData(timeRange, state, errors), ctx }) };
  };

  it.each(cases)('keeps the report order on %s', (_, timeRange, state, errors) => {
    expect(bound(timeRange, state, errors).result.report).toMatchSnapshot('report');
  });

  // The whole result is large: two of the cases hold a deadline of each kind, a failed query and each setup fault.
  it.each([cases[1], cases[3]])('keeps the result of each cell and its card on %s', (_, timeRange, state, errors) => {
    const { index, result } = bound(timeRange, state, errors);
    expect(boundRecord(result)).toMatchSnapshot('cells');
    // the cards and the chart regions read the same result: in panel edit and in view mode
    for (const editing of [true, false]) {
      const cardCtx = { theme, replaceVariables: ctx.replaceVariables, index, xml: XML, editing };
      const cards = CELLS.map(([id]) => [id, buildCard(id, result, cardCtx)]);
      const charts = chartUses(result).map((use) => [use.cellId, chartRow(use, result, cardCtx)]);
      expect(plain({ cards, charts })).toMatchSnapshot(editing ? 'cards in panel edit' : 'cards in view mode');
    }
  });
});
