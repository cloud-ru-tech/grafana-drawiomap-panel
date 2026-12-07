import type { DisplayValue, FieldConfig } from '@grafana/data';
import type { StatusState } from '../types';
import type { CardRow, ChartLine, DirectionRowModel } from './types';

/**
 * Each field of each row kind, optional where a kind has none. Every `CardRow` is an `AnyRow` with no cast, so a test
 * reads a field of a row and compares it without first narrowing on `kind`.
 */
export interface AnyRow {
  key: string;
  kind: CardRow['kind'];
  title: string;
  text: string;
  state: CardRow['state'];
  stale: boolean;
  staleAfter?: number;
  href?: string;
  target?: '_blank';
  status?: StatusState;
  lines?: ChartLine[];
  more?: number;
  domain?: [number, number];
  directions?: DirectionRowModel[];
  format?: (value: number) => string;
  config?: FieldConfig;
  display?: DisplayValue;
}

/** The row as an `AnyRow`. */
export const anyRow = (row: CardRow): AnyRow => row;

/** The card with its rows as `AnyRow`. */
export const anyRows = <T extends { rows: CardRow[] }>(model: T): Omit<T, 'rows'> & { rows: AnyRow[] } => model;
