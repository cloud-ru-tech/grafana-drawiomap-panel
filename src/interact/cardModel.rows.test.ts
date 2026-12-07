import {
  CoreApp,
  createTheme,
  dateTime,
  FieldType,
  LoadingState,
  ThresholdsMode,
  type DataFrame,
  type DataQueryRequest,
  type FieldConfig,
  type Labels,
  type PanelData,
  type TimeRange,
} from '@grafana/data';
import { describe, expect, it, vi } from 'vitest';
import { assignTitles } from '../adapter/cellTitle';
import { applyContract, cellMetaFromAttrs } from '../adapter/portograph';
import { bindContextFor } from '../binding/context';
import { bind, type BoundUse } from '../binding/bind';
import { usesOf } from '../binding/boundTestKit';
import { withValue } from '../binding/halfTestKit';
import { validateConfig } from '../config/validate';
import type { Series } from '../query/snapshot';
import type { CellEntry, CellIndex, CellMeta } from '../types';
import { tooltipRows } from '../visuals/hoverSample';
import { buildCard, type CardContext } from './cardModel';
import { MAX_LINES, chartRow } from '../rows/rowModel';
import type { HistoryRow } from '../rows/types';
import { beforeFirstResult } from '../stage/drawBeforeData';
import { openedPanelKey } from '../stage/testScene';
import { anyRow, anyRows } from '../rows/rowTestKit';

const theme = createTheme();
const bindCtx = bindContextFor({ theme, replaceVariables: (s) => s, timeZone: 'utc', linkWidth: { min: 2, max: 10 } });
const T = [0, 60_000, 120_000];
const palette = (i: number) =>
  theme.visualization.getColorByName(theme.visualization.palette[[0, 1, 2, 3, 4, 5, 26, 30][i]]);

type Cell = [id: string, attrs: Record<string, string>, isEdge?: boolean];

function indexOf(cells: Cell[]): CellIndex {
  const metas: CellMeta[] = cells.map(([id, attrs, isEdge]) => cellMetaFromAttrs(id, attrs, isEdge ?? false));
  applyContract(metas);
  return new Map(metas.map((meta) => [meta.id, { meta } as CellEntry]));
}

function frame(
  refId: string,
  labels: Labels,
  values: Array<number | null> = [1],
  config: FieldConfig = {},
  times = T.slice(T.length - values.length)
): DataFrame {
  return {
    refId,
    length: values.length,
    fields: [
      { name: 'Time', type: FieldType.time, config: {}, values: times },
      { name: 'Value', type: FieldType.number, config, labels, values },
    ],
  };
}

const range = (rawTo: TimeRange['raw']['to'] = dateTime(120_000)): TimeRange => ({
  from: dateTime(0),
  to: dateTime(120_000),
  raw: { from: dateTime(0), to: rawTo },
});

function panelData(series: DataFrame[], timeRange = range()): PanelData {
  const refIds = [...new Set(series.map((f) => f.refId!))];
  const request: DataQueryRequest = {
    requestId: 'demo',
    app: CoreApp.Dashboard,
    startTime: 120_000,
    range: timeRange,
    timezone: 'utc',
    scopedVars: {},
    interval: '1m',
    intervalMs: 60_000,
    targets: refIds.map((refId) => ({ refId })),
  };
  return { state: LoadingState.Done, series, timeRange, request };
}

/** Bind the config and build the card of the cell `ap`. */
function card(classes: Record<string, unknown>, frames: DataFrame[], timeRange?: TimeRange) {
  const index = indexOf([['ap', { bind: 'ap', key: 'ap-1', label: 'AP 1' }]]);
  const validated = validateConfig({ version: 4, classes });
  const data = panelData(frames, timeRange);
  const bound = bind({ index, validated, data, ctx: bindCtx });
  const ctx: CardContext = { theme, replaceVariables: (s) => s, index };
  return anyRows(buildCard('ap', bound, ctx));
}

const historyRow = (model: ReturnType<typeof card>, i = 0) => {
  const row = model.rows.filter((r) => r.kind === 'history')[i];
  expect(row).toBeDefined();
  return row as HistoryRow;
};

/** The pinned tooltip of a history row, as `ChartHover` builds it from the lines of the row. */
const lineTooltip = (row: HistoryRow, time: number) =>
  tooltipRows(
    row.lines.map((l) => ({ ...l, format: row.format })),
    time,
    row.more
  );

const clients = (rows: unknown[], extra: Record<string, unknown> = {}) => ({
  ap: { match: { key: 'job' }, rows, ...extra },
});
const ssidFrames = (n: number, values: (i: number) => Array<number | null> = (i) => [i, i + 1, i + 2]) =>
  Array.from({ length: n }, (_, i) => frame('clients', { job: 'ap-1', ssid: `s${i}` }, values(i)));

describe('buildCard: drawn link titles', () => {
  const fixture = (target: Record<string, string> = {}, link: Record<string, string> = {}) => {
    const index = indexOf([
      ['0', { 'pg-schema': '1' }],
      ['a', { 'pg-kind': 'node', 'pg-id': 'a', label: 'A' }],
      ['b', { 'pg-kind': 'node', 'pg-id': 'b', label: 'B' }],
      ['c', { 'pg-kind': 'node', 'pg-id': 'c', label: 'C', ...target }],
      ['d', { 'pg-kind': 'node', 'pg-id': 'd', label: 'Switch C' }],
      [
        'l',
        { 'pg-kind': 'link', 'pg-id': 'l', 'pg-from': 'a', 'pg-to': 'b', bind: 'lan', key: 'l', cap: '1G', ...link },
        true,
      ],
    ]);
    assignTitles([...index.values()].map((entry) => entry.meta));
    const validated = validateConfig({ version: 4, classes: { lan: { match: { key: 'job' }, up: 'tx' } } });
    const data = panelData([frame('tx', { job: 'l' })]);
    return { index, validated, data };
  };
  const reconnected = '<mxGraphModel><root><mxCell id="l" edge="1" source="a" target="c"/></root></mxGraphModel>';

  it('uses the reconnected target in the card title and reads XML only when the card opens', () => {
    const { index, validated, data } = fixture();
    expect(index.get('l')?.meta.title).toBe('A ↔ B');
    const xml = reconnected;
    const ctx = { theme, replaceVariables: (s: string) => s, index, xml };
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    try {
      const bound = bind({ index, xml, validated, data, ctx: bindCtx });
      expect(parse).not.toHaveBeenCalled();
      for (let i = 0; i < 20; i++) {
        expect(buildCard('l', bound, ctx).title).toBe('A ↔ C');
      }
      expect(parse).toHaveBeenCalledTimes(1);
    } finally {
      parse.mockRestore();
    }
  });

  it.each([
    ['source="missing" target="c"', 'A ↔ C'],
    ['source="c" target="missing"', 'C ↔ B'],
    ['source="c"', 'C ↔ B'],
    ['target="c"', 'A ↔ C'],
    ['', 'A ↔ B'],
  ])('uses per-end pg fallback for %s', (ends, expected) => {
    const { index, validated, data } = fixture();
    const xml = `<mxGraphModel><root><mxCell id="l" edge="1" ${ends}/></root></mxGraphModel>`;
    const bound = bind({ index, xml, validated, data, ctx: bindCtx });
    expect(buildCard('l', bound, { theme, replaceVariables: (s) => s, index, xml }).title).toBe(expected);
  });

  it('keeps the pg title for a compressed page', () => {
    const { index, validated, data } = fixture();
    const xml = '<mxfile><diagram id="p1">7VnRbtowFP0a</diagram></mxfile>';
    const bound = bind({ index, xml, validated, data, ctx: bindCtx });
    expect(buildCard('l', bound, { theme, replaceVariables: (s) => s, index, xml }).title).toBe('A ↔ B');
  });

  it.each([
    ['', 'A (a) ↔ A (c)'],
    ['ch1', 'A ↔ A (ch1)'],
  ])('keeps title disambiguation after a reconnect, with link label %j', (label, expected) => {
    const { index, validated, data } = fixture({ label: 'A' }, { label });
    const xml = reconnected;
    const bound = bind({ index, xml, validated, data, ctx: bindCtx });
    expect(buildCard('l', bound, { theme, replaceVariables: (s) => s, index, xml }).title).toBe(expected);
  });

  it('names the drawn port with its node and port labels', () => {
    const { index, validated, data } = fixture({
      'pg-kind': 'port',
      'pg-id': 'd:eth1',
      'pg-node': 'd',
      'pg-port': 'eth1',
      label: 'Port C',
    });
    const xml = reconnected;
    const bound = bind({ index, xml, validated, data, ctx: bindCtx });
    expect(buildCard('l', bound, { theme, replaceVariables: (s) => s, index, xml }).title).toBe('A ↔ Switch C Port C');
  });
});

describe('buildCard: link row capacity (spec 3.8, A4)', () => {
  const traffic = [
    frame('tx', { job: 'ap-1' }, [8e6], { unit: 'bps' }),
    frame('rx', { job: 'ap-1' }, [2e6], { unit: 'bps' }),
  ];
  const linkRow = (
    attrs: Record<string, string> = {},
    extra: Record<string, unknown> = {},
    frames = traffic,
    isEdge = true
  ) => {
    const index = indexOf([['ap', { bind: 'ap', key: 'ap-1', ...attrs }, isEdge]]);
    const validated = validateConfig({
      version: 4,
      classes: clients([{ kind: 'updown', up: 'tx', down: 'rx' }], { up: 'tx', down: 'rx', ...extra }),
    });
    const data = panelData(frames);
    const xml = '<mxGraphModel><root><mxCell id="ap" edge="1" source="a" target="b"/></root></mxGraphModel>';
    const bound = bind({ index, validated, data, xml, ctx: bindCtx });
    return anyRow(buildCard('ap', bound, { theme, replaceVariables: (s) => s, index }).rows[0]);
  };
  const texts = (row: ReturnType<typeof linkRow>) => row.directions!.map((d) => d.text);

  it('shows the rate and percent of the cap attribute', () => {
    expect(texts(linkRow({ cap: '10M' }))).toEqual(['8 Mb/s · 80% of 10 Mb/s', '2 Mb/s · 20% of 10 Mb/s']);
  });

  it('keeps utilization and threshold colours equal to the link halves when a row overrides the rate unit', () => {
    const index = indexOf([['ap', { bind: 'ap', key: 'ap-1', cap: '10M' }, true]]);
    const validated = validateConfig({
      version: 4,
      classes: clients([{ kind: 'updown', up: 'tx', down: 'rx', unit: 'Mbits', decimals: 2 }], {
        up: 'tx',
        down: 'rx',
      }),
    });
    const data = panelData(
      traffic.map((f) => ({
        ...f,
        fields: f.fields.map((field) => ({
          ...field,
          config: {
            ...field.config,
            color: { mode: 'thresholds' },
            thresholds: {
              mode: ThresholdsMode.Absolute,
              steps: [
                { value: -Infinity, color: 'green' },
                { value: 90, color: 'red' },
              ],
            },
          },
        })),
      }))
    );
    const bound = bind({ index, validated, data, ctx: bindCtx });
    const link = bound.cells.get('ap')!.patch!.link!;
    expect(link.a2b).toMatchObject({ percent: 80, color: theme.visualization.getColorByName('green') });
    expect(link.b2a).toMatchObject({ percent: 20, color: theme.visualization.getColorByName('green') });
    const row = anyRow(buildCard('ap', bound, { theme, replaceVariables: (s) => s, index }).rows[0]);
    expect(row.directions!.map((d) => d.color)).toEqual([link.a2b!.color, link.b2a!.color]);
    expect(texts(row)).toEqual(['8.00 Tb/s · 80% of 10 Tb/s', '2.00 Tb/s · 20% of 10 Tb/s']);
    expect(data.series[0].fields[1].config.unit).toBe('bps');
  });

  it('uses the class speed refId before cap, with the class match and the speed field unit', () => {
    const frames = [
      ...traffic,
      frame('speed', { job: 'ap-1' }, [20], { unit: 'Mbits' }),
      frame('speed', { job: 'ap-2' }, [100], { unit: 'Mbits' }),
    ];
    expect(texts(linkRow({ cap: '10M' }, { capacity: 'speed' }, frames))).toEqual([
      '8 Mb/s · 40% of 20 Mb/s',
      '2 Mb/s · 10% of 20 Mb/s',
    ]);
  });

  it.each([
    ['source', ['8 Mb/s · 16% of 50 Mb/s', '2 Mb/s · 20% of 10 Mb/s']],
    ['target', ['8 Mb/s · 80% of 10 Mb/s', '2 Mb/s · 4% of 50 Mb/s']],
  ])('keeps asymmetric cap on the geometry with at=%s', (at, expected) => {
    expect(texts(linkRow({ cap: '50M/10M', at }))).toEqual(expected);
  });

  it('resolves each capacity refId by geometry and falls back to cap for an invalid speed', () => {
    const frames = [
      ...traffic,
      frame('ab_speed', { job: 'ap-1' }, [40e6], { unit: 'bps' }),
      frame('ba_speed', { job: 'ap-1' }, [0], { unit: 'bps' }),
    ];
    const row = linkRow({ cap: '50M/10M', at: 'target' }, { capacity: { a2b: 'ab_speed', b2a: 'ba_speed' } }, frames);
    expect(texts(row)).toEqual(['8 Mb/s · 80% of 10 Mb/s', '2 Mb/s · 5% of 40 Mb/s']);
  });

  it('keeps one scale and converts byte rates before it computes the percent', () => {
    const row = linkRow({ cap: '10M' }, {}, [traffic[0], frame('rx', { job: 'ap-1' }, [250_000], { unit: 'Bps' })]);
    expect(texts(row)).toEqual(['8 Mb/s · 80% of 10 Mb/s', '2 Mb/s · 20% of 10 Mb/s']);
    expect(row.domain).toEqual([-8.8e6, 8.8e6]);
  });

  it('shows raw rates without capacity, even when the field has Max', () => {
    const frames = traffic.map((f) => ({
      ...f,
      fields: f.fields.map((field) => ({ ...field, config: { ...field.config, max: 10e6 } })),
    }));
    expect(texts(linkRow({}, {}, frames))).toEqual(['8 Mb/s', '2 Mb/s']);
  });

  it('keeps node rows raw despite a cap attribute and class capacity', () => {
    const frames = [...traffic, frame('speed', { job: 'ap-1' }, [10e6], { unit: 'bps' })];
    expect(texts(linkRow({ cap: '10M' }, { capacity: 'speed' }, frames, false))).toEqual(['8 Mb/s', '2 Mb/s']);
  });
});

describe('buildCard: N lines (spec 3.7)', () => {
  it('draws 8 of 9 series and gives "+1 more"', () => {
    const row = historyRow(card(clients([{ kind: 'history', query: 'clients' }]), ssidFrames(9)));
    expect(MAX_LINES).toBe(8);
    expect(row.lines).toHaveLength(8);
    expect(row.more).toBe(1);
    expect(row.lines.map((l) => l.label)).toEqual(Array.from({ length: 8 }, (_, i) => `s${i}`));
    expect(row.lines.map((l) => l.color)).toEqual(Array.from({ length: 8 }, (_, i) => palette(i)));
  });

  it('gives the bare value when one label differs, and all differing labels when more differ (ADR 0003)', () => {
    const one = historyRow(card(clients([{ kind: 'history', query: 'clients' }]), ssidFrames(2)));
    expect(one.lines.map((l) => l.label)).toEqual(['s0', 's1']);
    const frames = [
      frame('clients', { job: 'ap-1', ssid: 'a', band: '2g' }, [1, 2, 3]),
      frame('clients', { job: 'ap-1', ssid: 'b', band: '5g' }, [4, 5, 6]),
    ];
    const two = historyRow(card(clients([{ kind: 'history', query: 'clients' }]), frames));
    expect(two.lines.map((l) => l.label)).toEqual(['{band="2g", ssid="a"}', '{band="5g", ssid="b"}']);
  });

  it('keeps the colour and the label of each line after a frame reorder', () => {
    const cfg = clients([{ kind: 'history', query: 'clients' }]);
    const frames = ssidFrames(4);
    const a = historyRow(card(cfg, frames));
    const b = historyRow(card(cfg, [...frames].reverse()));
    const pairs = (row: HistoryRow) => row.lines.map((l) => [l.label, l.color, l.values]);
    expect(pairs(b)).toEqual(pairs(a));
  });

  it('keeps the slot of a series with no finite value and shows "No data" for it in the tooltip model', () => {
    const frames = [
      frame('clients', { job: 'ap-1', ssid: 'a' }, [1, 2, 3]),
      frame('clients', { job: 'ap-1', ssid: 'b' }, [null, null, null]),
      frame('clients', { job: 'ap-1', ssid: 'c' }, [4, 5, 6]),
    ];
    const row = historyRow(card(clients([{ kind: 'history', query: 'clients' }]), frames));
    expect(row.lines.map((l) => [l.label, l.color, l.noData])).toEqual([
      ['a', palette(0), false],
      ['b', palette(1), true],
      ['c', palette(2), false],
    ]);
    expect(lineTooltip(row, 120_000)).toEqual({
      time: 120_000,
      list: [
        { label: 'a', color: palette(0), value: '3' },
        { label: 'b', color: palette(1), value: 'No data' },
        { label: 'c', color: palette(2), value: '6' },
      ],
      more: 0,
    });
  });

  it('shares one Y range: lines at 49 and 51 give [0, 51]; min auto gives [47.45, 52.55] (R8)', () => {
    const frames = [
      frame('clients', { job: 'ap-1', ssid: 'a' }, [49, 49, 49]),
      frame('clients', { job: 'ap-1', ssid: 'b' }, [51, 51, 51]),
    ];
    expect(historyRow(card(clients([{ kind: 'history', query: 'clients' }]), frames)).domain).toEqual([0, 51]);
    const [lo, hi] = historyRow(card(clients([{ kind: 'history', query: 'clients', min: 'auto' }]), frames)).domain;
    expect(lo).toBeCloseTo(47.45);
    expect(hi).toBeCloseTo(52.55);
  });

  it('takes the row max and the field Min and Max into the shared range', () => {
    const frames = [frame('clients', { job: 'ap-1', ssid: 'a' }, [10, 20, 30], { min: 5, max: 60 })];
    expect(historyRow(card(clients([{ kind: 'history', query: 'clients' }]), frames)).domain).toEqual([5, 60]);
    expect(historyRow(card(clients([{ kind: 'history', query: 'clients', max: 80 }]), frames)).domain).toEqual([5, 80]);
  });

  it('a row unit or decimals builds a new display processor', () => {
    const frames = [frame('temp', { job: 'ap-1' }, [40, 41, 42.345], { unit: 'percent' })];
    const plain = card(clients([{ kind: 'value', query: 'temp' }]), frames);
    expect(plain.rows[0].text).toBe('42.3%');
    const shown = card(clients([{ kind: 'value', query: 'temp', unit: 'celsius', decimals: 2 }]), frames);
    expect(shown.rows[0].text).toBe('42.35 °C');
    const history = historyRow(
      card(clients([{ kind: 'history', query: 'temp', unit: 'celsius', decimals: 0 }]), frames)
    );
    expect(history.format?.(42.345)).toBe('42 °C');
    expect(history.text).toBe('42 °C');
  });

  it('reduces a value row across its series, and shows "Mixed units" for units that do not convert', () => {
    const frames = [
      frame('rate', { job: 'ap-1', port: '1' }, [1], { unit: 'Mbits' }),
      frame('rate', { job: 'ap-1', port: '2' }, [500], { unit: 'Kbits' }),
    ];
    expect(card(clients([{ kind: 'value', query: 'rate' }]), frames).rows[0].text).toBe('1.50 Mb/s');
    const mixed = [
      frame('rate', { job: 'ap-1', port: '1' }, [1], { unit: 'celsius' }),
      frame('rate', { job: 'ap-1', port: '2' }, [2], { unit: 'percent' }),
    ];
    expect(card(clients([{ kind: 'value', query: 'rate' }]), mixed).rows[0].text).toBe('Mixed units');
  });

  it('an updown row with N series reduces per timestamp; a missing member is a gap', () => {
    const frames = [
      frame('tx', { job: 'ap-1', port: '1' }, [1, 2, null], { unit: 'bps' }),
      frame('tx', { job: 'ap-1', port: '2' }, [3, 4, 5], { unit: 'bps' }),
      frame('rx', { job: 'ap-1', port: '1' }, [7, 8, 9], { unit: 'bps' }),
    ];
    const model = card(clients([{ kind: 'updown', up: 'tx', down: 'rx' }]), frames);
    const row = model.rows[0];
    expect(row.kind).toBe('updown');
    const [up, down] = row.directions!;
    expect([up.direction, up.mirrored, down.direction, down.mirrored]).toEqual(['up', false, 'down', true]);
    expect(up.history.state === 'ready' && [...up.history.values]).toEqual([4, 6, null]);
    expect(down.history.state === 'ready' && [...down.history.values]).toEqual([7, 8, 9]);
    // one shared scale for both directions
    expect(row.domain![0]).toBeCloseTo(-9.9);
    expect(row.domain![1]).toBeCloseTo(9.9);
  });

  it('an updown row: a value that the unit conversion makes infinite is a gap, as with the general align', () => {
    const frames = [
      frame('tx', { job: 'ap-1' }, [1, 1], { unit: 'bps' }, [0, 60_000]),
      frame('rx', { job: 'ap-1' }, [1, Number.MAX_VALUE], { unit: 'Bps' }, [0, 60_000]),
    ];
    const [up, down] = card(clients([{ kind: 'updown', up: 'tx', down: 'rx' }]), frames).rows[0].directions!;
    expect(up.history.state === 'ready' && [...up.history.values]).toEqual([1, 1]);
    expect(down.history.state === 'ready' && [...down.history.values]).toEqual([8, null]);
    expect(down.history.state === 'ready' && [down.history.latestValue, down.history.sampleAt]).toEqual([8, 0]);
  });

  it('an updown row with a negative zero shows a zero', () => {
    const frames = [
      frame('tx', { job: 'ap-1' }, [-0], { unit: 'bps' }, [0]),
      frame('rx', { job: 'ap-1' }, [1], { unit: 'bps' }, [0]),
    ];
    const [up] = card(clients([{ kind: 'updown', up: 'tx', down: 'rx' }]), frames).rows[0].directions!;
    expect(up.history.state === 'ready' && Object.is(up.history.latestValue, 0)).toBe(true);
  });

  it('the pinned tooltip model lists all drawn lines at the hovered time, then "+N more"', () => {
    const row = historyRow(card(clients([{ kind: 'history', query: 'clients' }]), ssidFrames(10)));
    const tip = lineTooltip(row, 61_000)!;
    expect(tip.time).toBe(60_000);
    expect(tip.list.map((r) => r.value)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(tip.list.map((r) => r.color)).toEqual(row.lines.map((l) => l.color));
    expect(tip.more).toBe(2);
  });

  it('a row whose series are stale shows stale (spec 3.5 step 6)', () => {
    const frames = [frame('clients', { job: 'ap-1', ssid: 'a' }, [5], {}, [0])];
    const cfg = clients(
      [
        { kind: 'history', query: 'clients' },
        { kind: 'value', query: 'clients' },
      ],
      {
        freshness: '1m',
      }
    );
    // an absolute range: the age at the end of the range decides
    const absolute = card(cfg, frames);
    expect(absolute.rows.map((r) => r.stale)).toEqual([true, true]);
    // a relative range: a deadline for the clock of the card, not stale yet
    const relative = card(cfg, frames, range('now'));
    expect(relative.rows.map((r) => [r.stale, r.staleAfter])).toEqual([
      [false, 60_000],
      [false, 60_000],
    ]);
    const fresh = card(cfg, [frame('clients', { job: 'ap-1', ssid: 'a' }, [5, 6, 7])]);
    expect(fresh.rows.map((r) => r.stale)).toEqual([false, false]);
  });

  it('shows "No data" for a row with zero series, and keeps the rows in the order of the class', () => {
    const model = card(
      clients([
        { kind: 'metadata', label: 'Key', text: '${key}' },
        { kind: 'history', query: 'clients' },
        { kind: 'drilldown', label: 'Open', url: '/d/ap?var-ap=${key}' },
      ]),
      [frame('clients', { job: 'other' })]
    );
    expect(model.title).toBe('AP 1');
    expect(model.rows.map((r) => [r.kind, r.title, r.text])).toEqual([
      ['metadata', 'Key', 'ap-1'],
      ['history', 'clients', 'No data'],
    ]);
    expect(historyRow(model).lines).toEqual([]);
    expect(model.links.map((l) => [l.title, l.href])).toEqual([['Open', '/d/ap?var-ap=ap-1']]);
  });

  it('keeps one row title for one series and for N series: the label, else the refId', () => {
    const cfg = clients([{ kind: 'history', query: 'clients' }]);
    expect(historyRow(card(cfg, ssidFrames(1))).title).toBe('clients');
    expect(historyRow(card(cfg, ssidFrames(3))).title).toBe('clients');
    const named = [frame('clients', { job: 'ap-1' }, [1, 2, 3], { displayName: 'Clients' })];
    expect(historyRow(card(cfg, named)).title).toBe('Clients');
    expect(historyRow(card(clients([{ kind: 'history', query: 'clients', label: 'Users' }]), named)).title).toBe(
      'Users'
    );
  });

  it('gives the field config of the first series, with the row unit, to the chart', () => {
    const frames = [frame('temp', { job: 'ap-1' }, [40, 41, 42], { unit: 'percent', max: 100 })];
    const row = historyRow(card(clients([{ kind: 'history', query: 'temp', unit: 'celsius' }]), frames));
    expect(row.config).toMatchObject({ unit: 'celsius', max: 100 });
  });

  it('a status that is not normal comes first, with its reason', () => {
    const model = card({ ap: { match: { key: 'job' }, status: 'up', rows: [{ kind: 'value', query: 'up' }] } }, [
      frame('up', { job: 'ap-1' }, [null, null, null]),
    ]);
    expect(model.rows[0]).toMatchObject({ kind: 'status', status: 'missing', text: 'No value' });
  });
});

describe('card and chart feeds from Use.end (S4c)', () => {
  const build = (at?: string, rowOwn = false, chartOwn = false, halves = true) => {
    const index = indexOf([
      ['a', {}],
      ['b', { key: 'node-b' }],
      ['p', {}],
      ['l', { bind: 'lan', cap: '50M/10M', ...(at ? { at } : {}) }, true],
    ]);
    const validated = validateConfig({
      version: 4,
      classes: {
        lan: {
          match: { key: 'job' },
          ...(halves ? { up: 'tx', down: 'rx' } : {}),
          rows: [{ kind: 'updown', up: 'tx', down: 'rx', ...(rowOwn ? { match: { id: 'edge' } } : {}) }],
          chart: { kind: 'updown', up: 'tx', down: 'rx', ...(chartOwn ? { match: { id: 'edge' } } : {}) },
        },
      },
    });
    const data = panelData([
      frame('tx', { job: 'node-b', edge: 'l' }, [5e6, 6e6, 7e6], { unit: 'bps' }),
      frame('rx', { job: 'node-b', edge: 'l' }, [1e6, 1.5e6, 2e6], { unit: 'bps' }),
    ]);
    const xml =
      '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="a" parent="1"/><mxCell id="b" parent="1"/><mxCell id="p" parent="b"/>' +
      '<mxCell id="l" parent="1" edge="1" source="a" target="p"/></root></mxGraphModel>';
    const bound = bind({ index, xml, validated, data, ctx: bindCtx });
    const ctx: CardContext = { theme, replaceVariables: (s) => s, index };
    const row = anyRow(buildCard('l', bound, ctx).rows[0]);
    const chart = anyRow(
      chartRow({ cellId: 'l', path: 'classes.lan.chart', chart: { kind: 'updown', up: 'tx', down: 'rx' } }, bound, ctx)!
    );
    return { row, chart, bound };
  };
  const directionValues = (row: ReturnType<typeof build>['row']) =>
    row.directions!.map((d) => ({
      direction: d.direction,
      mirrored: d.mirrored,
      text: d.text,
      color: d.color,
      values: d.history.state === 'ready' ? d.history.values : [],
    }));

  it('AC9/13: inferred target matches explicit target in the row and the chart', () => {
    const inferred = build();
    const explicit = build('target');
    expect(directionValues(inferred.row)).toEqual(directionValues(explicit.row));
    expect(directionValues(inferred.chart)).toEqual(directionValues(explicit.chart));
    for (const row of [inferred.row, inferred.chart]) {
      expect(row.directions!.map((d) => d.text)).toEqual(['7 Mb/s · 70% of 10 Mb/s', '2 Mb/s · 4% of 50 Mb/s']);
      expect(row.directions![0].history).toMatchObject({ values: [5e6, 6e6, 7e6] });
      expect(row.directions![1].history).toMatchObject({ values: [1e6, 1.5e6, 2e6] });
    }
  });

  it.each([
    [true, false],
    [false, true],
    [true, true],
  ])('AC22: row own=%s and chart own=%s keep their own feeds', (rowOwn, chartOwn) => {
    const { row, chart, bound } = build(undefined, rowOwn, chartOwn);
    expect(withValue(bound.cells.get('l')?.patch?.link?.a2b).value).toBe(2e6);
    for (const [model, own] of [
      [row, rowOwn],
      [chart, chartOwn],
    ] as const) {
      expect(model.directions!.map((d) => d.text)).toEqual(
        own
          ? ['7 Mb/s · 14% of 50 Mb/s', '2 Mb/s · 20% of 10 Mb/s']
          : ['7 Mb/s · 70% of 10 Mb/s', '2 Mb/s · 4% of 50 Mb/s']
      );
    }
  });

  it('AC22: adding dependent halves does not change an end-free row or chart', () => {
    const before = build(undefined, true, true, false);
    const after = build(undefined, true, true, true);
    expect(directionValues(after.row)).toEqual(directionValues(before.row));
    expect(directionValues(after.chart)).toEqual(directionValues(before.chart));
    expect(after.bound.cells.get('l')?.measured).toMatchObject({ end: 'target', reason: 'only' });
  });

  it.each([false, true])('AC13: preserves at=target on a vertex, port=%s', (port) => {
    const index = indexOf([
      ['0', { 'pg-schema': '1' }],
      ['n', { 'pg-kind': 'node', 'pg-id': 'rtr-a' }],
      [
        'v',
        {
          bind: 'lan',
          key: 'node-a',
          at: 'target',
          ...(port
            ? {
                'pg-kind': 'port',
                'pg-id': 'rtr-a:eth1',
                'pg-node': 'rtr-a',
                'pg-port': 'eth1',
              }
            : {}),
        },
      ],
    ]);
    const chart = { kind: 'updown' as const, up: 'tx', down: 'rx' };
    const validated = validateConfig({ version: 4, classes: { lan: { match: { key: 'job' }, rows: [chart], chart } } });
    const data = panelData([
      frame('tx', { job: 'node-a' }, [7e6], { unit: 'bps' }),
      frame('rx', { job: 'node-a' }, [2e6], { unit: 'bps' }),
    ]);
    const bound = bind({ index, validated, data, ctx: bindCtx });
    const ctx: CardContext = { theme, replaceVariables: (s) => s, index };
    const row = anyRow(buildCard('v', bound, ctx).rows[0]);
    const region = anyRow(chartRow({ cellId: 'v', path: 'classes.lan.chart', chart }, bound, ctx)!);
    expect(bound.cells.get('v')?.measured).toBeUndefined();
    expect(usesOf(bound, 'v')!.every((u) => u.end === 'target')).toBe(true);
    for (const model of [row, region]) {
      expect(model.directions!.map((d) => [d.direction, d.text, d.mirrored])).toEqual([
        ['up', '7 Mb/s', false],
        ['down', '2 Mb/s', true],
      ]);
    }
  });
});

describe('card capacity from the bound cell (S5)', () => {
  const build = () => {
    const index = indexOf([
      ['a', {}],
      ['b', {}],
      ['pa', {}],
      ['pb', {}],
      ['l', { bind: 'lan', cap: '50M/10M' }, true],
    ]);
    const validated = validateConfig({
      version: 4,
      classes: {
        lan: {
          match: { key: 'job' },
          capacity: 'speed',
          rows: [{ kind: 'updown', up: 'tx', down: 'rx', match: { id: 'edge' } }],
        },
      },
    });
    const data = panelData([
      frame('tx', { edge: 'l' }, [5e6, 6e6, 7e6], { unit: 'bps' }),
      frame('rx', { edge: 'l' }, [1e6, 1.5e6, 2e6], { unit: 'bps' }),
      frame('speed', { job: 'node-b' }, [1e9], { unit: 'bps' }),
    ]);
    const xml =
      '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="a" parent="1"/><mxCell id="b" parent="1"/><mxCell id="pa" parent="a"/><mxCell id="pb" parent="b"/>' +
      '<mxCell id="l" parent="1" edge="1" source="pa" target="pb"/></root></mxGraphModel>';
    const bound = bind({ index, xml, validated, data, ctx: bindCtx });
    const ctx: CardContext = { theme, replaceVariables: (s) => s, index };
    return { row: anyRow(buildCard('l', bound, ctx).rows[0]), bound };
  };

  it('AC24: an updown row with no halves shows the percent of the cap of the measured end port', () => {
    // The row is end-free, so the link has no dependent use: it measures the source, and the source port has the cap.
    const index = indexOf([
      ['a', {}],
      ['pa', { cap: '50M/10M' }],
      ['b', {}],
      ['l', { bind: 'lan' }, true],
    ]);
    const validated = validateConfig({
      version: 4,
      classes: { lan: { match: { id: 'edge' }, rows: [{ kind: 'updown', up: 'tx', down: 'rx' }] } },
    });
    const data = panelData([
      frame('tx', { edge: 'l' }, [5e6, 6e6, 7e6], { unit: 'bps' }),
      frame('rx', { edge: 'l' }, [1e6, 1.5e6, 2e6], { unit: 'bps' }),
    ]);
    const xml =
      '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="a" parent="1"/><mxCell id="pa" parent="a"/><mxCell id="b" parent="1"/>' +
      '<mxCell id="l" parent="1" edge="1" source="pa" target="b"/></root></mxGraphModel>';
    const bound = bind({ index, xml, validated, data, ctx: bindCtx });
    const ctx: CardContext = { theme, replaceVariables: (s) => s, index };
    expect(bound.cells.get('l')?.capacity?.a2b).toEqual({ amount: 50e6, source: 'attr', cellId: 'pa' });
    expect(anyRow(buildCard('l', bound, ctx).rows[0]).directions!.map((d) => d.text)).toEqual([
      '7 Mb/s · 14% of 50 Mb/s',
      '2 Mb/s · 20% of 10 Mb/s',
    ]);
  });

  it('AC27: an unmeasured link with a dependent capacity query: the card shows 14% of the own cap', () => {
    const { row, bound } = build();
    expect(bound.cells.get('l')?.measured).toMatchObject({ end: 'none' });
    expect(bound.report.map((e) => e.kind)).toEqual(['unmeasured-link']);
    expect(row.directions!.map((d) => d.text)).toEqual(['7 Mb/s · 14% of 50 Mb/s', '2 Mb/s · 20% of 10 Mb/s']);
  });
});

describe('buildCard: the placeholder data of scenes before the first query result', () => {
  it('shows Loading data on status and query rows before the first result, and No data / down after a real Done', () => {
    const index = indexOf([['ap', { bind: 'ap', key: 'ap-1', label: 'AP 1' }]]);
    const validated = validateConfig({
      version: 4,
      classes: {
        ap: {
          match: { key: 'job' },
          status: 'up',
          missing: 'down',
          rows: [
            { kind: 'value', label: 'CPU', query: 'cpu' },
            { kind: 'history', label: 'Clients', query: 'clients' },
          ],
        },
      },
    });
    // the `emptyPanelData` of scenes, through the panel boundary of a panel that Draw before data opened
    const emptyPanelData = beforeFirstResult(openedPanelKey(), {
      state: LoadingState.Done,
      series: [],
      timeRange: range(),
    } as PanelData);
    const preBound = bind({ index, validated, data: emptyPanelData, ctx: bindCtx });
    const preCard = buildCard('ap', preBound, {
      theme,
      replaceVariables: (s) => s,
      index,
    });
    expect(preCard.rows).toMatchObject([
      { kind: 'status', status: 'missing', text: 'Loading data' },
      { kind: 'value', state: 'loading', text: 'Loading data' },
      { kind: 'history', state: 'loading', text: 'Loading data' },
    ]);

    const realDone: PanelData = {
      ...panelData([]),
      request: {
        ...panelData([]).request!,
        targets: [{ refId: 'up' }, { refId: 'cpu' }, { refId: 'clients' }],
      },
    };
    const doneBound = bind({ index, validated, data: realDone, ctx: bindCtx });
    const doneCard = buildCard('ap', doneBound, {
      theme,
      replaceVariables: (s) => s,
      index,
    });
    expect(doneCard.rows).toMatchObject([
      { kind: 'status', status: 'down', text: 'No data' },
      { kind: 'value', state: 'empty', text: 'No data' },
      { kind: 'history', state: 'empty', text: 'No data' },
    ]);
  });

  it('aligns status and setup card texts between view mode and panel edit', () => {
    const validated = validateConfig({
      version: 4,
      classes: {
        bad: { match: { host: 'host' }, status: 'up', rows: [{ kind: 'value', query: 'missing_q' }] },
        abs: { status: 'up' },
      },
    });
    const index = indexOf([
      ['c-missing-attr', { bind: 'bad' }],
      ['c-unknown-class', { bind: 'nope' }],
      ['c-abs', { bind: 'abs' }],
      ['c-partial', { bind: 'bad', host: 'p1' }],
    ]);
    const data: PanelData = {
      ...panelData([frame('up', { host: 'p1', i: '1' }, [1]), frame('up', { host: 'p1', i: '2' }, [null])]),
      request: {
        ...panelData([]).request!,
        targets: [{ refId: 'up' }],
      },
    };
    const bound = bind({ index, validated, data, ctx: bindCtx });
    const ctx = (editing: boolean) => ({ theme, replaceVariables: (s: string) => s, index, editing });

    // View mode hides setup internals as "No data"
    expect(buildCard('c-missing-attr', bound, ctx(false)).rows[0].text).toBe('No data');
    expect(buildCard('c-unknown-class', bound, ctx(false)).rows[0].text).toBe('No data');
    expect(buildCard('c-abs', bound, ctx(false)).rows[0].text).toBe('No data');
    expect(buildCard('c-partial', bound, ctx(false)).rows).toMatchObject([
      { kind: 'status', text: 'Incomplete data' },
      { kind: 'value', text: 'No data' },
    ]);

    // Panel edit shows setup details and partial counts
    expect(buildCard('c-missing-attr', bound, ctx(true)).rows[0].text).toBe('No attribute "host"');
    expect(buildCard('c-unknown-class', bound, ctx(true)).rows[0].text).toBe('Unknown class');
    expect(buildCard('c-abs', bound, ctx(true)).rows[0].text).toBe('Class has no match');
    expect(buildCard('c-partial', bound, ctx(true)).rows).toMatchObject([
      { kind: 'status', text: 'Incomplete data (1 of 2 empty)' },
      { kind: 'value', text: 'Unknown query' },
    ]);
  });
});

describe('buildCard: a bound cell made by hand', () => {
  const index = indexOf([['c', { label: 'Cell' }]]);
  const ctx = (editing: boolean): CardContext => ({ theme, replaceVariables: (s) => s, index, editing });
  const use = (path: string, over: Partial<BoundUse> = {}): BoundUse => ({
    use: { kind: 'row', refId: 'q', match: {}, path, row: { kind: 'value', query: 'q' } },
    snapshot: { state: 'empty' },
    series: [],
    ...over,
  });
  /** One cell with one row slot for each use: the card reads only the bound cell. */
  const boundOf = (uses: BoundUse[], kind: 'value' | 'updown' = 'value') => ({
    cells: new Map([
      [
        'c',
        {
          uses,
          patch: {
            cellId: 'c',
            urls: [],
            rows:
              kind === 'updown'
                ? [{ path: 'rows[0]', kind }]
                : uses.map((u) => ({ path: u.use.path, kind: 'value' as const })),
          },
        },
      ],
    ]),
  });

  it('shows the problem of a use in panel edit and "No data" in view mode, from the bound use alone', () => {
    const bound = boundOf([
      use('rows[0]', { problem: { kind: 'unknown-query', reason: 'Unknown query' } }),
      use('rows[1]', { problem: { kind: 'missing-attr', reason: 'Missing attribute key', attr: 'key' } }),
      use('rows[2]', { problem: { kind: 'matcher-error', reason: 'Matcher error', detail: 'bad' } }),
      use('rows[3]', { snapshot: { state: 'error', message: 'boom' } }),
      use('rows[4]', { snapshot: { state: 'loading' } }),
      use('rows[5]'),
    ]);
    expect(buildCard('c', bound, ctx(true)).rows.map((r) => [r.text, r.state])).toEqual([
      ['Unknown query', 'unsupported'],
      ['No attribute "key"', 'unsupported'],
      ['Regex is not valid', 'unsupported'],
      ['Query failed', 'error'],
      ['Loading data', 'loading'],
      ['No data', 'empty'],
    ]);
    expect(buildCard('c', bound, ctx(false)).rows.map((r) => [r.text, r.state])).toEqual([
      ['No data', 'empty'],
      ['No data', 'empty'],
      ['No data', 'empty'],
      ['Query failed', 'error'],
      ['Loading data', 'loading'],
      ['No data', 'empty'],
    ]);
  });

  it('reads the stale state of a row from its uses: stale when one use is, with the first deadline', () => {
    const rows = buildCard(
      'c',
      boundOf([use('rows[0]', { stale: true }), use('rows[1]', { staleAfter: 9000 }), use('rows[2]')]),
      ctx(false)
    ).rows;
    expect(rows.map((r) => [r.stale, r.staleAfter])).toEqual([
      [true, undefined],
      [false, 9000],
      [false, undefined],
    ]);
    const updown = { kind: 'updown' as const, up: 'tx', down: 'rx' };
    const pair = boundOf(
      [
        use('rows[0].a2b', {
          use: { kind: 'row', refId: 'tx', match: {}, path: 'rows[0].a2b', row: updown },
          staleAfter: 5000,
        }),
        use('rows[0].b2a', {
          use: { kind: 'row', refId: 'rx', match: {}, path: 'rows[0].b2a', row: updown },
          stale: true,
          staleAfter: 3000,
        }),
      ],
      'updown'
    );
    expect(buildCard('c', pair, ctx(false)).rows).toMatchObject([{ kind: 'updown', stale: true, staleAfter: 3000 }]);
  });

  it('shows "Mixed units" for a use that the bind marked as mixed', () => {
    const series = (unit: string): Series => ({
      refId: 'q',
      labels: { unit },
      field: { name: 'Value', type: FieldType.number, config: { unit }, values: [1] },
      frameIndex: 0,
      fieldIndex: 1,
      times: [0],
      values: [1],
    });
    const mixed = use('rows[0]', {
      snapshot: { state: 'ready', frames: [] },
      series: [series('bps'), series('percent')],
      mixed: true,
    });
    expect(buildCard('c', boundOf([mixed]), ctx(false)).rows).toMatchObject([
      { text: 'Mixed units', state: 'unsupported' },
    ]);
  });
});
