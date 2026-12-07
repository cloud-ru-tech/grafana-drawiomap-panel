import type { DisplayValue, FieldConfig } from '@grafana/data';
import type { StatusState } from '../types';
import type { HistoryModel } from '../query/frames';

/** One line of a history chart (spec 3.7 "N lines"). A line with no finite value keeps its slot and draws nothing. */
export interface ChartLine {
  label: string;
  color: string;
  times: number[];
  values: Array<number | null>;
  noData: boolean;
}

/** One direction of an `updown` row. */
export interface DirectionRowModel {
  direction: 'up' | 'down';
  /** "↑" or "↓" by default */
  label: string;
  /** current value, for example "8.2 Mb/s · 8% of 100 Mb/s", or why there is no value */
  text: string;
  /** from the field config and thresholds of its own value, as a link half */
  color: string;
  /** drawn below the zero line (negative): down when the row has both directions */
  mirrored: boolean;
  history: HistoryModel;
}

/** What each row has, of every kind. */
interface RowBase {
  key: string;
  title: string;
  text: string;
  state: HistoryModel['state'];
  /** the series of the row are stale at the time of the bind (spec 3.5 step 6) */
  stale: boolean;
  /** the row turns stale at this time on a relative range; the card reads the clock again then */
  staleAfter?: number;
  /** the link of the row (its `url`): a click on the row in a pinned card opens it */
  href?: string;
  /** `_blank` for a new tab; undefined for the current tab */
  target?: '_blank';
}

/** A history row: up to MAX_LINES lines in one Y range, then "+N more". */
export interface HistoryRow extends RowBase {
  kind: 'history';
  /** the lines of the row, up to MAX_LINES (spec 3.7); none when the row has no series */
  lines: ChartLine[];
  /** the series after the drawn lines ("+N more") */
  more: number;
  /** the Y range of the chart of the row */
  domain: [number, number];
  /** formats a value of a line, with the display processor of the first series and the row unit and decimals */
  format?: (value: number) => string;
  /** the field config of the first series with the row unit and decimals; the chart reads its unit and Min/Max */
  config?: FieldConfig;
}

/** A value row: the value reduced across its series. */
export interface ValueRow extends RowBase {
  kind: 'value';
  /** the reduced value, for the bar gauge of a chart region */
  display?: DisplayValue;
  /** the field config of the first series with the row unit and decimals */
  config?: FieldConfig;
}

/** An `updown` row. A row with mixed units has no directions and no range. */
export interface UpdownRow extends RowBase {
  kind: 'updown';
  /** one entry for each direction */
  directions?: DirectionRowModel[];
  /** the symmetric Y range of the two directions */
  domain?: [number, number];
}

/** A metadata row: its resolved text. */
export interface MetadataRow extends RowBase {
  kind: 'metadata';
  state: 'ready';
}

/** The status row of a card: the status state and its reason. */
export interface StatusRow extends RowBase {
  kind: 'status';
  state: 'ready';
  /** the word takes the status colour */
  status: StatusState;
}

/** The row of a query use: a card row or a chart region. */
export type QueryRow = HistoryRow | ValueRow | UpdownRow;

/** One row of a card, by `kind`. */
export type CardRow = QueryRow | MetadataRow | StatusRow;
