import { formattedValueToString, getFieldDisplayName, type Field, type GrafanaTheme2 } from '@grafana/data';
import type { CardDisplayContext } from '../types';
import { halfState, type HalfContext } from '../binding/engine';
import { fieldDisplay, type HistoryModel } from '../query/frames';
import { noDataColor, schemeColor } from '../binding/color';
import { combinedTop, yDomain } from './domain';
import { boundUse, type BindResult, type BoundCell, type BoundUse } from '../binding/bind';
import type { CardContext } from '../binding/context';
import { NO_DATA_LABEL, statusShortText } from '../binding/statusText';
import { linkFeeds } from '../binding/linkFeeds';
import { directionHistory, shownField } from '../binding/rowData';
import { defaultReduce } from '../query/units';
import { reduceAcross, unitFactors } from '../query/reduce';
import type { Series } from '../query/snapshot';
import type { ChartConfig } from '../config/v4';
import type { UsePath } from '../config/report';
import type { CardRow, ChartLine, DirectionRowModel, HistoryRow, QueryRow, UpdownRow, ValueRow } from './types';

/** The most lines of one history chart; the other series give "+N more" (spec 3.7, D9). */
export const MAX_LINES = 8;

/** Height in px of the chart of a single-direction history row. */
export const SPARK_HEIGHT = 40;

/**
 * Chart height of a history row in px. A row with the zero line (up above, down mirrored below) is twice as tall as
 * a plain sparkline, so each half is as tall as one.
 */
export function chartHeight(row: CardRow): number {
  return row.kind === 'updown' && row.directions?.some((d) => d.mirrored) ? 2 * SPARK_HEIGHT : SPARK_HEIGHT;
}

/** The link-half context of a card: the field of the series formats the values and the capacity. */
function halfContext(ctx: CardDisplayContext): HalfContext {
  return {
    theme: ctx.theme,
    fieldThresholds: ctx.fieldThresholds,
    display: (series, value) => fieldDisplay(series.field, ctx.theme)(value),
  };
}

/** Eight distinct hues from the Grafana classic palette, in stable line order. */
function lineColor(theme: GrafanaTheme2, i: number): string {
  const palette = theme.visualization.palette;
  return theme.visualization.getColorByName(palette[[0, 1, 2, 3, 4, 5, 26, 30][i % MAX_LINES] % palette.length]);
}

const hasValue = (values: ReadonlyArray<number | null>) => values.some((v) => v !== null && Number.isFinite(v));

/**
 * The chart region of a cell (spec 3.9): the `chart` of its effective class, built with the rules of a card row. A
 * `history` chart draws up to MAX_LINES lines, a `value` chart gives the reduced value for a bar gauge, an `updown`
 * chart gives its two directions. Undefined when the cell has no use at the path of the chart.
 */
export function chartRow(
  use: { cellId: string; chart: ChartConfig; path: UsePath },
  bound: Pick<BindResult, 'cells'>,
  ctx: CardContext
): QueryRow | undefined {
  const cell = bound.cells.get(use.cellId);
  return cell && queryRow('chart', use.chart.kind, use.path, cell, ctx);
}

/**
 * The row of a query use: `history`, `value` or `updown` (two uses, `<path>.a2b` and `<path>.b2a`). The bind found the
 * series, the problem and the stale state of each use: the row reads them.
 */
export function queryRow(
  key: string,
  kind: QueryRow['kind'],
  path: UsePath,
  cell: BoundCell,
  ctx: CardContext
): QueryRow | undefined {
  if (kind === 'updown') {
    const a2b = boundUse(cell, `${path}.a2b`);
    const b2a = boundUse(cell, `${path}.b2a`);
    return a2b && b2a ? updownRow(key, [a2b, b2a], cell, ctx, staleOf([a2b, b2a])) : undefined;
  }
  const d = boundUse(cell, path);
  if (!d) {
    return undefined;
  }
  return kind === 'history' ? historyRow(key, d, ctx, staleOf([d])) : valueRow(key, d, ctx, staleOf([d]));
}

/** Spec 3.5 step 6: the row is stale when one of its uses is stale. A relative range gives the first deadline. */
function staleOf(uses: BoundUse[]): { stale: boolean; staleAfter?: number } {
  let stale = false;
  let staleAfter: number | undefined;
  for (const u of uses) {
    stale ||= !!u.stale;
    if (u.staleAfter !== undefined) {
      staleAfter = Math.min(staleAfter ?? Infinity, u.staleAfter);
    }
  }
  return staleAfter === undefined ? { stale } : { stale, staleAfter };
}

/** Why a use has nothing to show, with the state of the row; undefined when it has series. */
function noSeries(d: BoundUse, editing = false): { text: string; state: HistoryModel['state'] } | undefined {
  if (d.problem) {
    // the texts of a status with the same cause: view mode hides the setup details
    const { kind, attr: missingAttr, reason } = d.problem;
    return editing
      ? { text: statusShortText({ kind, missingAttr, reason }, true), state: 'unsupported' }
      : { text: NO_DATA_LABEL, state: 'empty' };
  }
  const state = d.snapshot.state;
  if (state === 'error') {
    return { text: 'Query failed', state: 'error' };
  }
  if (state === 'loading') {
    return { text: 'Loading data', state: 'loading' };
  }
  if (!d.series.length) {
    return { text: NO_DATA_LABEL, state: 'empty' };
  }
  return d.mixed ? { text: 'Mixed units', state: 'unsupported' } : undefined;
}

/** The value text of a use: the display processor of the first series, with the row unit and decimals (spec 3.7). */
function formatOf(shown: Field, ctx: CardDisplayContext): (value: number) => string {
  const display = fieldDisplay(shown, ctx.theme);
  return (value) => formattedValueToString(display(value));
}

/**
 * The title of a query row: the row label, else the display name in the field config, else the refId. It does not
 * read the series labels, so the title stays the same when the count of series changes; the lines carry them.
 */
function rowTitle(d: BoundUse, label: string | undefined): string {
  return label ?? d.series[0]?.field.config.displayName ?? d.use.refId;
}

/**
 * The label of a line (ADR 0003): the labels whose values differ among the first lines. One such label gives its bare
 * value, as the Grafana legend of a single label; more give `{key="value", …}`. No such label gives the display name
 * of the field.
 */
function lineLabel(d: BoundUse, s: Series): string {
  const frames = d.snapshot.state === 'ready' ? d.snapshot.frames : [];
  const keys = Object.keys(s.labels)
    .filter((key) => d.series.slice(0, MAX_LINES).some((other) => other.labels[key] !== s.labels[key]))
    .sort();
  if (keys.length === 1) {
    return s.labels[keys[0]];
  }
  return keys.length
    ? `{${keys.map((key) => `${key}=${JSON.stringify(s.labels[key])}`).join(', ')}}`
    : getFieldDisplayName(s.field, frames[s.frameIndex], frames);
}

function historyRow(
  key: string,
  d: BoundUse,
  ctx: CardContext,
  stale: { stale: boolean; staleAfter?: number }
): HistoryRow {
  const config = d.use.row;
  // the show fields (label, unit, decimals) of any query row or chart: the harness reads a value or an updown use as
  // a history row too; the range and the colours only of a history row or chart
  const show = config && config.kind !== 'metadata' && config.kind !== 'drilldown' ? config : undefined;
  const row = config?.kind === 'history' ? config : undefined;
  const base = { key, kind: 'history' as const, title: rowTitle(d, show?.label), ...stale, more: 0 };
  const missing = noSeries(d, !!ctx.editing);
  if (missing) {
    return { ...base, ...missing, lines: [], domain: yDomain([], { min: row?.min, max: row?.max }) };
  }
  const first = d.series[0];
  const units = unitFactors(d.series);
  const factors = 'mismatch' in units ? [] : units.factors;
  const lines = d.series.slice(0, MAX_LINES).map((s, i): ChartLine => {
    const f = factors[i] ?? 1;
    const values = f === 1 ? s.values : s.values.map((v) => (v === null ? null : v * f));
    return {
      label: lineLabel(d, s),
      // `colors` of the row or the chart, in order and again from the start; else the palette
      color:
        (row?.colors?.length && schemeColor(ctx.theme, row.colors[i % row.colors.length])) || lineColor(ctx.theme, i),
      times: s.times,
      values,
      noData: !hasValue(values),
    };
  });
  const shown = shownField(first.field, show ?? {});
  const domain = yDomain(
    lines.flatMap((l) => l.values),
    {
      min: row?.min,
      max: row?.max,
      fieldMin: first.field.config.min,
      fieldMax: first.field.config.max,
      unit: shown.config.unit,
    }
  );
  const format = formatOf(shown, ctx);
  // one line: its last value; N lines: the tooltip gives the values
  const last = lines.length === 1 ? lastValue(lines[0].values) : undefined;
  return {
    ...base,
    text: lines.length === 1 ? (last === undefined ? NO_DATA_LABEL : format(last)) : '',
    state: 'ready',
    lines,
    more: d.series.length - lines.length,
    domain,
    format,
    config: shown.config,
  };
}

function lastValue(values: ReadonlyArray<number | null>): number | undefined {
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i];
    if (v !== null && Number.isFinite(v)) {
      return v;
    }
  }
  return undefined;
}

function valueRow(
  key: string,
  d: BoundUse,
  ctx: CardContext,
  stale: { stale: boolean; staleAfter?: number }
): ValueRow {
  const row = d.use.row?.kind === 'value' ? d.use.row : undefined;
  const base = { key, kind: 'value' as const, title: rowTitle(d, row?.label), ...stale };
  const missing = noSeries(d, !!ctx.editing);
  if (missing) {
    return { ...base, ...missing };
  }
  const first = d.series[0];
  const reduced = reduceAcross(d.series, row?.reduce ?? defaultReduce(first.field.config.unit));
  if ('mismatch' in reduced || reduced.value === null) {
    return { ...base, text: NO_DATA_LABEL, state: 'empty' };
  }
  const shown = shownField(first.field, row ?? {});
  const display = fieldDisplay(shown, ctx.theme)(reduced.value);
  return { ...base, text: formattedValueToString(display), state: 'ready', display, config: shown.config };
}

/**
 * An `updown` row: up above the zero line, down mirrored below it, in one symmetric range (spec 3.7, 3.8.3). The
 * history of a direction is the reduce of its series at each timestamp; a missing member gives a gap. The colour and
 * the text of a direction come from `halfState`, as a link half.
 */
function updownRow(
  key: string,
  data: [BoundUse, BoundUse],
  cell: BoundCell,
  ctx: CardContext,
  stale: { stale: boolean; staleAfter?: number }
): UpdownRow {
  const config = data[0].use.row;
  const row = config?.kind === 'updown' ? config : undefined;
  const title = row?.label ?? `${row?.up ?? ''} / ${row?.down ?? ''}`;
  const feeds = linkFeeds(data[0].use.end, 'up', 'down');
  const byDirection = { [feeds.a2b]: data[0], [feeds.b2a]: data[1] } as Record<'up' | 'down', BoundUse>;
  const allSeries = data.flatMap((d) => d.series);
  const units = unitFactors(allSeries);
  if ('mismatch' in units) {
    return {
      key,
      kind: 'updown',
      title,
      text: 'Mixed units',
      state: 'unsupported',
      ...stale,
    };
  }
  let offset = 0;
  for (const direction of ['up', 'down'] as const) {
    const d = byDirection[direction];
    offset = d === data[0] ? 0 : data[0].series.length;
    byDirection[direction] = {
      ...d,
      series: d.series.map((s) => {
        const factor = units.factors[offset++];
        return {
          ...s,
          field: { ...s.field, config: { ...s.field.config, unit: units.unit }, display: undefined },
          values: s.values.map((v) => (v === null ? null : v * factor)),
        };
      }),
    };
  }
  const halves = halfContext(ctx);
  const directions = (['up', 'down'] as const).map((direction): DirectionRowModel => {
    const d = byDirection[direction];
    const label = direction === 'up' ? '↑' : '↓';
    const mirrored = direction === 'down';
    const missing = noSeries(d, !!ctx.editing);
    if (missing) {
      const history: HistoryModel =
        missing.state === 'empty' ? { state: 'empty' } : { state: 'unsupported', message: missing.text };
      return { direction, label, mirrored, history, text: missing.text, color: noDataColor(ctx.theme) };
    }
    const reduced = directionHistory(d, row?.reduce);
    const history: HistoryModel =
      reduced.state === 'ready'
        ? { ...reduced, field: shownField(reduced.field, row ?? {}) as typeof reduced.field }
        : reduced;
    // I25: the bind computes the capacity once for each link; the card has no end context.
    const capacity = cell.capacity?.[feeds.a2b === direction ? 'a2b' : 'b2a'] ?? { source: 'none' };
    // Keep the source unit for utilization; the row overrides only the display processor.
    const half = halfState(reduced, d.use.refId, capacity, {
      ...halves,
      display: (series, value) => halves.display({ ...series, field: shownField(series.field, row ?? {}) }, value),
    }).state;
    return { direction, label, mirrored, history, text: half.label, color: half.color };
  });
  const ready = directions.flatMap((d) => (d.history.state === 'ready' ? [d.history] : []));
  const top = combinedTop(ready.flatMap((h) => h.values));
  return {
    key,
    kind: 'updown',
    title,
    text: directions.map((d) => `${d.label} ${d.text}`).join('  '),
    state: ready.length ? 'ready' : directions[0].history.state,
    directions,
    domain: [-top, top],
    ...stale,
  };
}

/** The time after which a row of a card is stale on a relative range (`staleAfter`), or undefined. */
export function staleDeadline(row: CardRow): number | undefined {
  return row.staleAfter;
}
