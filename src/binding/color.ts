import {
  colorManipulator,
  type DisplayValue,
  type Field,
  getActiveThreshold,
  getFieldColorModeForField,
  type GrafanaTheme2,
  type ThresholdsConfig,
  ThresholdsMode,
} from '@grafana/data';
import { statusLevel, type StatusView } from './status';
import type { HalfState, StatusV4Fields } from '../types';

/** A CSS colour that the painter writes on a cell. */
export type Paint = string;

export interface ColorResult {
  color: string;
  stepIndex: number;
}

export function noDataColor(theme: GrafanaTheme2): string {
  return theme.colors.text.disabled;
}

/**
 * The marker of the stale state in the legend: a clock. Stale and missing are both grey by default,
 * so the marker tells them apart (missing has `?`).
 */
export const STALE_MARKER = '◷';

/** The default **Stale colour**: a mid grey, darker than the no-data grey of `missing` in the dark theme. */
export const DEFAULT_STALE_COLOR = 'gray';

/**
 * The resolved colour of the panel option **Stale colour**. An empty, transparent or unknown value gives the default
 * grey: a stale element must stay visible.
 */
export function panelStaleColor(theme: GrafanaTheme2, name: unknown): string {
  if (typeof name !== 'string' || name.trim() === '') {
    return DEFAULT_STALE_COLOR;
  }
  const color = theme.visualization.getColorByName(name);
  const known = typeof CSS === 'undefined' || typeof CSS.supports !== 'function' || CSS.supports('color', color);
  return known && alphaOf(color) > 0 ? color : DEFAULT_STALE_COLOR;
}

/** True when the text has a comma outside parentheses. */
function topComma(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (ch === ',' && depth === 0) {
      return true;
    }
  }
  return false;
}

/** A canvas (a sparkline) paints none of these: they need the CSS of an element. */
const NOT_FOR_CANVAS = /var\(|color-mix\(|light-dark\(|currentcolor|^(inherit|initial|unset|revert)$/i;

/** The two parts of `light-dark(a, b)` at its top-level comma (a part can be `rgb(1, 2, 3)`), else undefined. */
function lightDarkParts(text: string): [string, string] | undefined {
  const m = /^light-dark\((.*)\)$/i.exec(text);
  if (!m) {
    return undefined;
  }
  let depth = 0;
  for (let i = 0; i < m[1].length; i++) {
    const ch = m[1][i];
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (ch === ',' && depth === 0) {
      const light = m[1].slice(0, i).trim();
      const dark = m[1].slice(i + 1).trim();
      // exactly two parts: a third part makes the text not valid
      return light && dark && !topComma(dark) ? [light, dark] : undefined;
    }
  }
  return undefined;
}

/**
 * A colour of the config for the theme of the panel: a CSS colour, a Grafana colour name, or `light-dark(light,
 * dark)`, whose part follows the theme (the scheme of the panel, as the `light-dark()` paint of the diagram). A
 * canvas (a sparkline) cannot read `light-dark()`, so the panel picks the part. Undefined for a colour that the
 * browser does not know.
 */
export function schemeColor(theme: GrafanaTheme2, text: string): string | undefined {
  const parts = lightDarkParts(text.trim());
  const name = parts ? parts[theme.isDark ? 1 : 0] : text.trim();
  if (/^light-dark\(/i.test(text.trim()) && !parts) {
    return undefined;
  }
  const color = theme.visualization.getColorByName(name);
  // a colour that the browser or a canvas does not know gives undefined: the caller keeps its own colour
  const known = typeof CSS === 'undefined' || typeof CSS.supports !== 'function' || CSS.supports('color', color);
  return known && !NOT_FOR_CANVAS.test(color) ? color : undefined;
}

/**
 * The colour of a status state, from the theme: the palette red for down and critical, the palette orange for
 * warning, the no-data grey for missing. Stale has the colour of the panel option **Stale colour** (`staleColor`,
 * resolved), else the default grey. The elements, the problem icon and the legend share it.
 */
export function statusColor(status: Pick<StatusView, 'state'>, theme: GrafanaTheme2, staleColor?: string): string {
  if (status.state === 'stale') {
    return staleColor || DEFAULT_STALE_COLOR;
  }
  const level = statusLevel(status.state);
  return level === 'critical'
    ? theme.visualization.getColorByName('red')
    : level === 'warning'
      ? theme.visualization.getColorByName('orange')
      : noDataColor(theme);
}

/**
 * The colour of a status word as text: the semantic text colours of the theme, which keep their contrast in both
 * themes (the palette orange is too light for text on a white card). The paint, the problem icon and the legend use
 * `statusColor`. Stale is grey text, as its default paint.
 */
export function statusTextColor(status: Pick<StatusView, 'state'>, theme: GrafanaTheme2): string {
  if (status.state === 'stale') {
    return theme.colors.text.secondary;
  }
  const level = statusLevel(status.state);
  return level === 'critical'
    ? theme.colors.error.text
    : level === 'warning'
      ? theme.colors.warning.text
      : theme.colors.text.secondary;
}

/** The colour a status paints its element with (`statusPaintV4`); undefined with no status or the drawn colour. */
export function statusPaint(
  status: (Pick<StatusView, 'state'> & StatusV4Fields) | undefined,
  theme: GrafanaTheme2,
  staleColor?: string
): string | undefined {
  return status ? (statusPaintV4(status, theme, staleColor) ?? undefined) : undefined;
}

/**
 * The colour a v4 status paints its cell with (spec 3.4): the exact colour of the value for each value state, normal
 * included. Stale has the **Stale colour** (default grey) and missing the no-data grey, and give the red of a down with no value
 * (`missing: down`). Null when the cell keeps its drawn colour: a transparent value colour, or a normal status with no
 * colour.
 */
export function statusPaintV4(
  status: Pick<StatusView, 'state'> & StatusV4Fields,
  theme: GrafanaTheme2,
  staleColor?: string
): Paint | null {
  if (status.state === 'missing' || status.state === 'stale') {
    return statusColor(status, theme, staleColor);
  }
  if (!status.color) {
    return status.state === 'normal' ? null : statusColor(status, theme, staleColor);
  }
  return alphaOf(status.color) > 0 ? status.color : null;
}

/**
 * The status colour of a link's stroke. A painted status wins over the binding colour of the halves. One
 * exception: a missing status on a link with halves paints nothing, because each half shows its own state already
 * (the half with no data is grey; the other keeps the colour of its value). A link without halves takes the grey.
 * A normal status paints its value colour, or nothing when it has no colour.
 */
export function linkStatusPaint(
  patch: {
    link?: { a2b?: HalfState; b2a?: HalfState };
    statusView?: Pick<StatusView, 'state'> & StatusV4Fields;
  },
  theme: GrafanaTheme2,
  staleColor?: string
): string | undefined {
  const halves = !!(patch.link?.a2b || patch.link?.b2a);
  if (halves && patch.statusView?.state === 'missing') {
    return undefined;
  }
  return statusPaint(patch.statusView, theme, staleColor);
}

/** The share of the status colour in the tinted fill of a device. */
export const STATUS_TINT = 0.2;
/** The border of a device with a status: at least this wide, in the user units of its shape ... */
const STATUS_BORDER_MIN = 2;
/** ... and this many times the width the shape was drawn with. */
const STATUS_BORDER_SCALE = 1.5;

/** The width of the status border of a device whose shape was drawn `width` wide (0 for a shape with no stroke). */
export function statusBorderWidth(width: number): number {
  return Math.max(STATUS_BORDER_MIN, STATUS_BORDER_SCALE * width);
}

/** A stroke binding draws the shape with its original stroke plus this much. */
export const STROKE_TARGET_EXTRA = 1;

/** The widest stroke that a shape drawn `width` wide can ever show: a stroke binding or the status border. */
export function maxBodyWidth(width: number): number {
  return Math.max(width + STROKE_TARGET_EXTRA, statusBorderWidth(width));
}

/** The status colours of a theme as one string: a palette with other colours must paint every element again. */
export function statusPalette(theme: GrafanaTheme2, staleColor?: string): string {
  return (['critical', 'warning', 'missing', 'stale'] as const)
    .map((state) => statusColor({ state }, theme, staleColor))
    .join('|');
}

/** The channels of a CSS colour: red, green, blue (0 to 255) and alpha (0 to 1); undefined when it does not parse. */
export function colorChannels(value: string): [number, number, number, number] | undefined {
  try {
    const c = colorManipulator.decomposeColor(value.trim());
    const rgb = c.type.startsWith('hsl') ? colorManipulator.decomposeColor(colorManipulator.hslToRgb(c)) : c;
    if (!rgb.type.startsWith('rgb')) {
      return undefined;
    }
    const [r, g, b, a = 1] = rgb.values;
    return [r, g, b, a].every((n) => Number.isFinite(n)) ? [r, g, b, a] : undefined;
  } catch {
    return undefined;
  }
}

/** The alpha of a CSS colour, 0 to 1. A colour that is not understood, or not a plain colour (url, var), counts as opaque. */
export function alphaOf(value: string): number {
  const v = value.trim().toLowerCase();
  if (v === 'none' || v === 'transparent') {
    return 0;
  }
  const clamp = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1);
  const token = (t: string) => {
    const x = t.trim();
    if (x === 'none') {
      return 0;
    }
    return clamp(x.endsWith('%') ? parseFloat(x) / 100 : parseFloat(x));
  };
  if (v.startsWith('#')) {
    const hex = v.slice(1);
    if (!/^[0-9a-f]+$/.test(hex)) {
      return 1;
    }
    if (hex.length === 4) {
      return parseInt(hex[3] + hex[3], 16) / 255;
    }
    return hex.length === 8 ? parseInt(hex.slice(6), 16) / 255 : 1;
  }
  const fn = /^[a-z-]+\((.*)\)$/s.exec(v);
  if (!fn) {
    return 1;
  }
  const body = fn[1];
  if (body.includes('/')) {
    return token(body.split('/').pop()!);
  }
  if (body.includes(',')) {
    const parts = body.split(',');
    return parts.length === 4 ? token(parts[3]) : 1;
  }
  return 1;
}

/**
 * The fill of a device with a status: `fill` mixed with the status colour at `STATUS_TINT` (times the alpha of the
 * status colour). Undefined when the fill is not an opaque colour (none, a url, an alpha, a value that does not
 * parse) or the status colour does not parse: the border alone shows the status then.
 */
export function tintFill(fill: string, status: string): string | undefined {
  const base = colorChannels(fill);
  const over = colorChannels(status);
  if (!base || !over || base[3] < 1) {
    return undefined;
  }
  const t = STATUS_TINT * over[3];
  const mix = (i: number) => Math.round(base[i] + (over[i] - base[i]) * t);
  return `rgb(${mix(0)}, ${mix(1)}, ${mix(2)})`;
}

/**
 * The colour of a value from the Grafana field config of its field (effective config, incl. overrides):
 * the Color scheme and the Thresholds. The panel thresholds apply when the field has none.
 *
 * - With a capacity (`percent` is set): the colour input is the utilisation percent. The threshold steps
 *   are percent, in absolute and in percentage mode. A continuous scheme gets percent / 100 (0..1).
 * - Without a capacity: the display colour of the raw value, as in any Grafana panel.
 *
 * The step index is the active threshold step. The overlay shows it as data-dmap-step.
 */
export function colorFor(
  value: number | undefined,
  percent: number | undefined,
  field: Field | undefined,
  display: DisplayValue | undefined,
  panelThresholds: ThresholdsConfig | undefined,
  theme: GrafanaTheme2
): ColorResult {
  if (value === undefined || !Number.isFinite(value)) {
    return { color: noDataColor(theme), stepIndex: -1 };
  }
  const thresholds = field?.config?.thresholds ?? panelThresholds;
  const steps = thresholds?.steps ?? [];
  if (percent !== undefined) {
    const active = getActiveThreshold(percent, steps);
    const f = { ...field, config: { ...field?.config, thresholds } } as Field;
    const t = Math.min(1, Math.max(0, percent / 100));
    const color = getFieldColorModeForField(f).getCalculator(f, theme)(value, t, active);
    return { color, stepIndex: Math.max(0, steps.indexOf(active)) };
  }
  const input =
    thresholds?.mode === ThresholdsMode.Percentage && display?.percent !== undefined ? display.percent * 100 : value;
  const active = getActiveThreshold(input, steps);
  const color = display?.color ?? theme.visualization.getColorByName(active.color);
  return { color, stepIndex: Math.max(0, steps.indexOf(active)) };
}
