import type { DataFrame, DisplayValue, Field, GrafanaTheme2, ScopedVars, ThresholdsConfig } from '@grafana/data';

/* ---------- cells (from the SVG) ---------- */

/** The kind of a cell from its `pg-kind`, or from its geometry in a plain draw.io diagram. */
export type CellKind = 'node' | 'port' | 'link' | 'link-label' | 'other';

/**
 * The kind of a cell for the hover card (Options.hover.kinds). Portograph structure cells (canvas and layers,
 * groups and group titles, legend) have their own kinds. Cells of a plain draw.io diagram are nodes (vertices)
 * and links (edges).
 */
export type HoverKind = 'node' | 'link' | 'port' | 'link-label' | 'group' | 'canvas' | 'legend' | 'other';

/** One end of a link, parsed from pg-from / pg-to ("node", "node:port", "node:port#2"). */
export interface Endpoint {
  node: string;
  port?: string;
  ordinal: number;
  raw: string;
}

/** Pure description of one SVG cell group. No DOM references. */
export interface CellMeta {
  /** data-cell-id */
  id: string;
  kind: CellKind;
  /** pg-id when present, else id */
  key: string;
  /** data-meta-* attributes without the prefix, e.g. { 'pg-kind': 'link', capacity: '1000000000' } */
  attrs: Record<string, string>;
  /** Visible label text. For a link: the text of its link-label cell (pg-of), else its own label. */
  labelText: string;
  /** Human-readable name for cards and lists (adapter/cellTitle). A cell that was never indexed has none: use labelText. */
  title?: string;
  /** The cell id for a list or a heading: decoded with pg-schema, raw without it (adapter/cellTitle). */
  handle?: string;
  isEdge: boolean;
  from?: Endpoint;
  to?: Endpoint;
}

export interface CellEntry {
  meta: CellMeta;
  group: SVGGElement;
  /** First shape primitive of a vertex (rect|path|ellipse|polygon|image) outside the label group. */
  shape?: SVGGraphicsElement;
  /** Edge polyline: first path with fill="none". */
  line?: SVGPathElement;
  /** Edge arrow heads: later paths with pointer-events="all". */
  arrows: SVGPathElement[];
  /** Edge end markers drawn as an <ellipse> or <circle> (the dot of a bare end), with the end of the path that each closes. Computed once when the SVG is indexed. */
  ends?: Array<{ el: SVGGraphicsElement; end: 'start' | 'end' }>;
  /** Label element: a <text>, the <g> around the <text> lines of a multi-line label, or a foreignObject. */
  label?: Element;
  /** Node parts outside the node group (icon, icon tile, description): the cell id of the node. */
  ownerId?: string;
  original: {
    /** Inline stroke-width of the edge line, or of the vertex shape. */
    strokeWidth?: string;
    text?: string;
    /** Deep clones of the label child nodes. Reset puts copies of them back after a text patch. */
    labelNodes?: Node[];
  };
}

/** Keyed by cell id (data-cell-id). */
export type CellIndex = Map<string, CellEntry>;

/* ---------- series (from panel data) ---------- */

export interface SeriesInfo {
  refId?: string;
  name: string;
  labels: Record<string, string>;
  values: number[];
  times?: number[];
  field: Field;
  frame: DataFrame;
}

/* ---------- panel options ---------- */

export interface Diagram {
  xml: string;
  svg: string;
  hash: string;
  updatedAt: string;
}

export type ZoomMode = 'fit' | 'fit-width' | 'original' | 'custom';

/** Where a fitted diagram goes when the panel has a different aspect: top (centred horizontally) or centre. */
export type ZoomAlign = 'top' | 'center';

export interface ZoomOptions {
  mode: ZoomMode;
  percent: number;
  wheel: boolean;
  pan: boolean;
  /** Default: top. */
  align?: ZoomAlign;
  /** Fit and Fit width do not shrink the diagram below this scale (1 = 100 %); the stage scrolls instead. 0: off. */
  minScale?: number;
  /** Show Zoom in (+) and Zoom out (−) buttons in the top-left corner of the panel. Default: true. */
  controls?: boolean;
}

export interface Options {
  diagram?: Diagram;
  /** The v4 configuration: classes and overrides (spec 2.2). The panel reads it through `validateConfig`. */
  config?: unknown;
  /**
   * The build id that the generator writes (spec 7.3.5). The panel reads it only to tell a generated panel apart in
   * the inspector (spec 5.4).
   */
  build?: string;
  /** Removed: the rules of version 1. A saved value loads and the panel ignores it. */
  rules?: unknown;
  zoom: ZoomOptions;
  linkWidth: LinkWidthOptions;
  /** Removed: the status band above the diagram. Saved maxRows 0 reads as problems.show false; any other value reads as true. */
  summary?: { maxRows: number };
  /** Show data problems in the problem icon in the top-left corner. Panel edit still shows setup problems when off. Default: true. */
  problems?: { show: boolean };
  /** The colour of a stale cell or link (a Grafana colour name or a CSS colour). Default: `gray` (`DEFAULT_STALE_COLOR`). */
  stale?: { color: string };
  /**
   * The cells that open a hover or pinned card (default: node, link, port, other), and the hover focus: the rest of
   * the diagram dims around a hovered link or node (default: on). An earlier saved focus: a boolean (true is `on`,
   * false is `off`) or the development value `shift` (now `off`).
   */
  hover?: { kinds: HoverKind[]; focus?: FocusMode | 'shift' | boolean };
  /** The colour legend in a corner of the panel and the last data timestamp. Default: shown, collapsed, bottom-right. */
  legend?: LegendOptions;
  /** Draw the diagram with grey cells before the first query result (best-effort). Default: true. */
  drawBeforeData?: boolean;
  /**
   * The highlight entries of the **Highlight by** control: attribute names (`role`) or scoped paths
   * (`site/room/rack`), in their canonical text. Default: none, and the panel shows no control. The panel reads the
   * saved value with `highlightEntries`: a value that is not an array of strings is no entries.
   */
  highlightBy?: string[];
}

/** One step of the link speed scale: a half whose capacity (bit/s) is at least `min` is drawn `width` units wide. */
export interface WidthTier {
  min: number;
  width: number;
}

/**
 * The drawn width of a link half. `load` (the default): from `min` to `max` with the load in percent. `capacity`: from
 * the capacity of the half. With no `tiers`, on a log scale from `min` (the slowest link of the panel) to `max` (the
 * fastest); with `tiers`, the width of the highest tier whose `min` is at most the capacity. A half with no capacity
 * has `min`. The colour shows the load in both modes.
 */
export interface LinkWidthOptions {
  min: number;
  max: number;
  mode?: 'load' | 'capacity';
  tiers?: WidthTier[];
}

export type LegendCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface LegendOptions {
  show: boolean;
  corner: LegendCorner;
  /** The legend starts as a small chip. A missing key means collapsed. */
  collapsed?: boolean;
  /** The time of the newest sample shows at the bottom, beside the legend. A missing key means shown. */
  timestamp?: boolean;
}

/** The options after the defaults: the panel reads these. Internal, never saved. */
export interface ResolvedOptions extends Options {
  problems: { show: boolean };
  stale: { color: string };
  hover: { kinds: HoverKind[]; focus: FocusMode };
  legend: LegendOptions;
  drawBeforeData: boolean;
}

/**
 * The hover focus: `on` dims on hover (Shift over a hover card hides the card; Shift with no hover card stops the dim);
 * `off` dims only while Shift is held.
 */
export type FocusMode = 'on' | 'off';

/**
 * The saved options with an earlier Hover focus written as its mode (a boolean, or the earlier `shift` mode that is
 * now `off`) and an earlier `summary.maxRows` written as `problems.show`; other options as they are.
 */
export function migrateOptions(saved: Options | undefined): Options {
  const options = saved ?? ({} as Options);
  const focus = options.hover?.focus;
  const migrateFocus = (typeof focus === 'boolean' || focus === 'shift') && !!options.hover;
  const migrateSummary = options.summary?.maxRows !== undefined && options.problems === undefined;
  if (!migrateFocus && !migrateSummary) {
    return options;
  }
  const next: Options = { ...options };
  if (migrateFocus && next.hover) {
    next.hover = { ...next.hover, focus: focusModeOf(focus) };
  }
  if (migrateSummary) {
    next.problems = { show: options.summary!.maxRows !== 0 };
    delete next.summary;
  }
  return next;
}

/**
 * The focus mode of a saved value: a boolean of a panel saved before the Shift modes, the earlier `shift` mode (the
 * dim only while Shift is held, now `off`), or a mode.
 */
export function focusModeOf(value: unknown): FocusMode {
  return value === false || value === 'off' || value === 'shift' ? 'off' : 'on';
}

export const DEFAULT_OPTIONS: ResolvedOptions = {
  zoom: { mode: 'fit', percent: 100, wheel: false, pan: false, align: 'top', controls: true },
  linkWidth: {
    min: 2,
    max: 10,
    mode: 'load',
    // no tiers: the Link speed mode places the widths on a log scale of the capacities on the panel
    tiers: [],
  },
  problems: { show: true },
  stale: { color: 'gray' },
  hover: { kinds: ['node', 'link', 'port', 'other'], focus: 'on' },
  legend: { show: true, corner: 'bottom-right', collapsed: true, timestamp: true },
  drawBeforeData: true,
};

/**
 * The saved options with the defaults below them, one level deep. Old saved options can have no problems, hover or
 * legend, and a group can have only some of its keys: the defaults fill the rest. A saved `summary.maxRows` of 0
 * reads as `problems.show` false; any other saved value reads as true. Other keys go through unchanged.
 */
export function withDefaults(options: Options): ResolvedOptions {
  // Fallback when saved options load without running the migration handler (which deletes summary and sets problems.show).
  const showProblems =
    options.problems?.show ?? (options.summary?.maxRows === 0 ? false : DEFAULT_OPTIONS.problems.show);
  return {
    ...DEFAULT_OPTIONS,
    ...options,
    zoom: { ...DEFAULT_OPTIONS.zoom, ...options.zoom },
    linkWidth: { ...DEFAULT_OPTIONS.linkWidth, ...options.linkWidth },
    problems: { show: showProblems },
    stale: { ...DEFAULT_OPTIONS.stale, ...options.stale },
    hover: {
      ...DEFAULT_OPTIONS.hover,
      ...options.hover,
      focus: focusModeOf(options.hover?.focus ?? DEFAULT_OPTIONS.hover.focus),
    },
    legend: { ...DEFAULT_OPTIONS.legend, ...options.legend },
    drawBeforeData: options.drawBeforeData ?? DEFAULT_OPTIONS.drawBeforeData,
  };
}

/** Where the capacity of a link half comes from. The first source that gives a value wins, in this order. */
export type CapacitySource = 'series' | 'attr' | 'none';

/* ---------- binding output ---------- */

/** The status state of a cell: the health state from its status query, or why it has none (spec 3.4, 3.6). */
export type StatusState = 'normal' | 'warning' | 'critical' | 'down' | 'missing' | 'stale';

/** Structured cause of a non-normal cell status, for problem grouping and hover cards. */
export type StatusProblemKind =
  | 'down'
  | 'critical'
  | 'warning'
  | 'stale'
  | 'no-data-down'
  | 'no-data-nodata'
  | 'no-value'
  | 'partial-no-value'
  | 'missing-timestamp'
  | 'query-failed'
  | 'loading'
  | 'invalid-binding'
  | 'unknown-class'
  | 'class-no-match'
  | 'unknown-query'
  | 'missing-attr'
  | 'matcher-error';

/** How old the oldest sample of a status is against its freshness limit (spec 3.5). */
export interface StaleAge {
  /** the time of the oldest last sample, in ms */
  sampleAt: number;
  /** the freshness limit, in ms */
  freshnessMs: number;
  /** true on a relative time range, false on an absolute range */
  relativeRange: boolean;
  /** the shift between the request start time and the range end in ms, on a relative range */
  lagMs?: number;
}

/**
 * The status of a cell (spec 3.4): the one type that the bind gives and that the painter, the card, the problem list
 * and the legend read. For a value state, `state` is the state of the display, and `color` and `text` are the exact
 * display of the value. A status with no value is `missing` (or `down` for `missing: down`), with the text "–" and no
 * colour: the painter takes the theme colour.
 */
export interface Status {
  /** the rank for the worst of N, the problem list and the legend */
  state: StatusState;
  /** the display colour of the value; a transparent colour keeps the drawn colour */
  color?: string;
  text: string;
  /** the refId of the status use; empty for a cell that cannot bind */
  refId: string;
  /** why the status has no value, or why it is stale */
  reason?: string;
  /** the raw value that gives `color` and `text`; the legend finds the mapping of the value with it */
  value?: number;
  /** structured cause for problem grouping and card texts */
  kind?: StatusProblemKind;
  /** partial coverage counts for `partial-no-value` */
  partial?: { empty: number; total: number };
  /** missing cell attribute name for `missing-attr` */
  missingAttr?: string;
  /** the age of the oldest sample, on a stale status */
  stale?: StaleAge;
}

/** The value label beside each link half (A13). The config schema (`config/v4`) reads these values. */
export type LinkLabelMode = 'none' | 'value' | 'percent';

/** The head style of each link half. The config schema (`config/v4`) reads these values. */
export type ArrowStyle = 'point' | 'triangle' | 'none';

/** The kind of a card row in the config (`rows[].kind`, `config/v4`). */
export type RowKind = 'history' | 'value' | 'updown' | 'metadata' | 'drilldown';

/** What a link half paints, with a value or without one. */
interface HalfPaint {
  color: string;
  width: number;
  /** "41 Mb/s · 41% of 100 Mb/s", "no data" or "unavailable". The hover card shows it. */
  label: string;
  /** index into the threshold steps that produced the colour; -1 for a half with no value */
  stepIndex: number;
  /** the capacity in the canonical unit of the field (bit/s for a data rate), when the half has one */
  capacity?: number;
  capacitySource?: CapacitySource;
}

/** A link half with a value: the value, its display and its series are always there. */
export interface HalfValue extends HalfPaint {
  status: 'ok';
  value: number;
  display: DisplayValue;
  series: SeriesInfo;
  /** the load in percent of the capacity; a half with no capacity has none */
  percent?: number;
  /** `percent` as text (`percentText`: "41%", "<1%", ">999%"); the card and the link labels show it */
  percentDisplay?: string;
  /** the capacity in the unit of the field, formatted once; the card and the labels show it.
   * Only its text is valid: its colour and percent do not follow the thresholds of the field. */
  capacityDisplay?: DisplayValue;
}

/**
 * A link half with no value. `nodata`: its query gives no value now. `unbound`: the direction is configured but
 * cannot bind for this cell (its query is unknown, skipped or unusable).
 */
export interface HalfEmpty extends HalfPaint {
  status: 'nodata' | 'unbound';
}

/** The state of a link half, by `status`: a half with a value, or a grey half with none. */
export type HalfState = HalfValue | HalfEmpty;

/**
 * The value text on a cell (the `text` of its class): the reduced value in the display of its field, or the no-data
 * text when the use gives no value.
 */
export type TextState =
  { status: 'ok'; text: string; value: number; display: DisplayValue } | { status: 'nodata'; text: string };

export interface LinkTarget {
  /** the resolved urlTitle; without it the card gives a default title */
  title?: string;
  url: string;
  /** false: the link opens in the current tab (`urlNewTab: false`); else a new tab */
  newTab?: boolean;
}

/**
 * One row of the card of a cell, in the order of the rows of its effective class. A `metadata` row holds its
 * resolved text and a `drilldown` row its resolved URL; a row whose template does not resolve is not in the list
 * (spec 3.3). A query row holds only its path: its series are in the bind result under the path of its use. Another
 * row with a `url` holds the resolved URL of its link; a URL that does not resolve drops the link, not the row.
 */
export interface RowSlot {
  /** the path of the row in the config: the `UsePath` of its use (config/report) */
  path: string;
  kind: RowKind;
  label?: string;
  text?: string;
  url?: string;
  /** a row with `newTab: false` opens its link in the current tab */
  newTab?: boolean;
}

/**
 * The patch of a cell: what the bind gives for it, and what the painter, the card, the legend and the problem list
 * read. The bind does not read the clock (spec 3.5): `atClock` gives the patches at a moment.
 */
export interface CellPatch {
  cellId: string;
  /** The status of the status use of the cell. A cell that cannot bind has a `missing` status with no refId. */
  status?: Status;
  /** On a relative time range: after the moment `at` (ms), the cell shows this stale `status`. */
  staleAfter?: { at: number; status: Status };
  /** `labelMode`: what the value label of each half shows (`display.link.label.mode`, `none` when absent) */
  link?: { a2b?: HalfState; b2a?: HalfState; labelMode?: LinkLabelMode; arrow?: ArrowStyle };
  /** The value text on the cell. */
  text?: TextState;
  /** the display url after template resolution; dashboard variables are resolved later by replaceVariables */
  urls: LinkTarget[];
  /** The rows of the card. */
  rows?: RowSlot[];
  /**
   * The cell is configured but nothing binds: an item that touched it was skipped, or its id is ambiguous. The
   * applier paints it in the no-data colour and never restores the drawn fill.
   */
  unavailable?: { reason: string; color: string };
}

export type PatchMap = Map<string, CellPatch>;

export interface BindContext {
  theme: GrafanaTheme2;
  /** The panel default thresholds. They apply when a field has no thresholds. */
  fieldThresholds?: ThresholdsConfig;
  /** Grafana replaceVariables from PanelProps */
  replaceVariables: (text: string, scopedVars?: ScopedVars) => string;
  /** formats a raw value with the field's display processor (unit, decimals, mappings) */
  display: (series: SeriesInfo, value: number) => DisplayValue;
  linkWidth: LinkWidthOptions;
}

/** The inputs of the hover card: the part of the bind inputs that the card reads. */
export type CardDisplayContext = Pick<BindContext, 'theme' | 'replaceVariables' | 'fieldThresholds'>;

/* ---------- editor ---------- */

export interface DrawioModalProps {
  xml: string;
  title?: string;
  /** edit: show the editor until the user saves or exits. export-only: load, export svg, close. */
  mode: 'edit' | 'export-only';
  isDark: boolean;
  onSave: (result: { xml: string; svg: string }) => void;
  onClose: () => void;
}
