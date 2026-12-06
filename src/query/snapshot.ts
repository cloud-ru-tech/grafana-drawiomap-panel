import type { DataFrame, Field, Labels } from '@grafana/data';

export type QuerySnapshot =
  | { state: 'loading' }
  | { state: 'ready'; frames: DataFrame[] }
  | { state: 'empty' }
  | { state: 'error'; message: string };

export interface Series {
  refId: string;
  labels: Labels;
  field: Field;
  frameIndex: number;
  fieldIndex: number;
  times: number[];
  values: Array<number | null>;
}
