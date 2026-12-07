import { type DisplayValue, type Field, FieldType, formattedValueToString } from '@grafana/data';
import type { BindContext, CapacitySource, HalfState, SeriesInfo } from '../types';
import { colorFor, noDataColor } from './color';
import { halfWidth } from './linkWidth';
import { bitsWithNote, inFieldUnit } from './capacity';
import type { HistoryModel } from '../query/frames';

/*
 * The state of a link half and of a card direction (spec 3.8): the colour, the width and the text of one direction
 * from its history and its capacity. The bind (`bind`) and the card (`buildCard`) share it.
 */

const seriesOf = new WeakMap<HistoryModel, Map<string, SeriesInfo>>();

/** The series of a model without its gaps, built once per model and refId. */
function historySeries(model: Extract<HistoryModel, { state: 'ready' }>, refId: string): SeriesInfo {
  let cache = seriesOf.get(model);
  if (!cache) {
    cache = new Map();
    seriesOf.set(model, cache);
  }
  const seen = cache.get(refId);
  if (seen) {
    return seen;
  }
  // the arrays of the series (without gaps) cost a copy of the whole history; only the card and the charts read
  // them, so they are built on the first read. The bind reads the field and the latest value only.
  let gapless: { values: number[]; times: number[] } | undefined;
  const copy = () => {
    if (!gapless) {
      const values: number[] = [];
      const times: number[] = [];
      for (let i = 0; i < model.values.length; i++) {
        const value = model.values[i];
        if (value !== null) {
          values.push(value);
          times.push(model.timestamps[i]);
        }
      }
      gapless = { values, times };
    }
    return gapless;
  };
  const series: SeriesInfo = {
    refId,
    name: model.field.name,
    labels: model.field.labels ?? {},
    field: model.field,
    get values() {
      return copy().values;
    },
    get times() {
      return copy().times;
    },
    frame: { length: model.values.length, fields: [model.timeField, model.field] },
  };
  cache.set(refId, series);
  return series;
}

/** A shared empty array for a series without history; frozen, so no reader can change it. */
const NO_VALUES = Object.freeze([]) as unknown as number[];

/** The identity of a series without its history: the display of a value reads the field only. */
const withoutHistory = (series: SeriesInfo, field: Field = series.field): SeriesInfo => ({
  refId: series.refId,
  name: series.name,
  labels: series.labels,
  field,
  values: NO_VALUES,
  times: NO_VALUES,
  frame: series.frame,
});

const NO_DATA_LABEL = 'no data';

/** "4.10" reads "4.1", "100.00" reads "100": a capacity is a round figure, its text carries no filler zeros. */
const withoutTrailingZeros = (shown: DisplayValue): DisplayValue =>
  /^-?\d+\.\d*0$/.test(shown.text) ? { ...shown, text: shown.text.replace(/\.?0+$/, '') } : shown;
const capacityFields = new Map<string, Field>();
/** The cap of `capacityFields`: a user who types unit strings in the editor must not grow it without end. */
const MAX_CAPACITY_FIELDS = 256;
/**
 * The field a capacity is formatted with: the unit of the values, automatic decimals, no cached processor. The text
 * of a capacity depends on the type, the unit, the mappings and the no-value text only: the bounds (`min`, `max`) feed
 * the percent and the colour of a display value, never its text. A field without mappings and a no-value text
 * shares one capacity field per type and unit, so the display of the bind builds one processor for all link halves.
 */
function capacityField(field: Field): Field {
  const { unit, mappings, noValue } = field.config ?? {};
  const plain = field.type === FieldType.number && !field.config?.type && !mappings?.length && noValue === undefined;
  const key = `${field.type}|${unit ?? ''}`;
  const seen = plain ? capacityFields.get(key) : undefined;
  if (seen) {
    return seen;
  }
  if (plain) {
    const shared: Field = { name: 'capacity', type: field.type, config: { unit }, values: [] };
    if (capacityFields.size >= MAX_CAPACITY_FIELDS) {
      capacityFields.clear();
    }
    capacityFields.set(key, shared);
    return shared;
  }
  return { ...field, display: undefined, config: { ...field.config, decimals: undefined } };
}

/** A value in the unit of its field, in bit/s. */
function bitsOf(value: number, s: SeriesInfo, notes: string[]): number {
  const rate = bitsWithNote(value, s.field.config?.unit);
  if (rate.note) {
    notes.push(rate.note);
  }
  return rate.bits;
}

/**
 * The context that `halfState` needs: the bind has all of it, the card builds its own `display`. A card direction draws
 * no stroke: with no `linkWidth` the width is 0.
 */
export type HalfContext = Pick<BindContext, 'theme' | 'fieldThresholds' | 'display'> &
  Partial<Pick<BindContext, 'linkWidth'>>;

/** The stroke width of a half, or 0 for a context with no `linkWidth` (a card direction). */
function widthOf(percent: number | undefined, capacity: number | undefined, ctx: HalfContext): number {
  return ctx.linkWidth ? halfWidth(percent, capacity, ctx.linkWidth) : 0;
}

/**
 * The state of one direction from its history and its resolved capacity: the colour, the width and the card text.
 * A link half and a card direction both come from here. The capacity never produces a value on its own: without a
 * value the direction is grey "no data"; without a capacity it has no percent and the colour of the raw value.
 */
export function halfState(
  model: HistoryModel,
  refId: string,
  cap: { amount?: number; source: CapacitySource },
  ctx: HalfContext
): { state: HalfState; notes: string[] } {
  if (model.state !== 'ready' || model.latestValue === undefined) {
    return {
      state: {
        status: 'nodata',
        color: noDataColor(ctx.theme),
        // the speed of a link is known without data: in capacity mode the half keeps its tier width
        width: widthOf(undefined, cap.amount, ctx),
        label: NO_DATA_LABEL,
        stepIndex: -1,
        capacity: cap.amount,
        capacitySource: cap.source,
      },
      notes: [],
    };
  }
  const series = historySeries(model, refId);
  const value = model.latestValue;
  const notes: string[] = [];
  const capacity = cap.amount;
  // the capacity is in the canonical unit; the field unit tells how to read the value
  const percent = capacity === undefined ? undefined : (bitsOf(value, series, notes) / capacity) * 100;
  const display = model.latestDisplayValue ?? ctx.display(withoutHistory(series), value);
  // the capacity, once, in the unit of the field with automatic decimals: the card and the labels show this text
  const capacityDisplay =
    capacity === undefined
      ? undefined
      : withoutTrailingZeros(
          ctx.display(withoutHistory(series, capacityField(series.field)), inFieldUnit(capacity, series.field))
        );
  const { color, stepIndex } = colorFor(value, percent, series.field, display, ctx.fieldThresholds, ctx.theme);
  const text = formattedValueToString(display);
  const percentDisplay = percent === undefined ? undefined : percentText(percent);
  const label =
    percentDisplay === undefined || capacityDisplay === undefined
      ? text
      : `${text} · ${percentDisplay} of ${formattedValueToString(capacityDisplay)}`;
  return {
    state: {
      status: 'ok',
      color,
      width: widthOf(percent, capacity, ctx),
      label,
      stepIndex,
      value,
      percent,
      percentDisplay,
      capacity,
      capacitySource: capacity === undefined ? 'none' : cap.source,
      capacityDisplay,
      display,
      series,
    },
    notes,
  };
}

/**
 * The text of a load percent, the one for the card and the link labels: a real 0 is "0%", a load above 0 and under
 * 0.5 is "<1%" (never a good-looking "0%"), above 999 is ">999%", else the rounded whole percent.
 */
export function percentText(percent: number): string {
  if (percent > 0 && percent < 0.5) {
    return '<1%';
  }
  if (percent > 999) {
    return '>999%';
  }
  return `${Math.round(percent)}%`;
}
