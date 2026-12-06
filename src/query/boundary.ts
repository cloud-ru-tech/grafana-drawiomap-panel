import type { DataFrame } from '@grafana/data';

/**
 * The boundary copy. Grafana keeps the value arrays of a field by reference, and a streaming datasource appends to
 * them in place. One copy per result, before the index (`panelQueries`): every consumer, model and series shares it read-only.
 */
export function copyFrames(frames: DataFrame[]): DataFrame[] {
  return frames.map((frame) => ({
    ...frame,
    fields: frame.fields.map((field) => ({ ...field, values: Array.from(field.values) })),
  }));
}
