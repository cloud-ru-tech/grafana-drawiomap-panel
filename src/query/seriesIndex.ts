import type { DataFrame, Labels } from '@grafana/data';
import type { ReportEntry } from '../config/report';
import { indexFrames } from './frames';

import type { Series } from './snapshot';
export type { Series } from './snapshot';

/** Encode label values in matcher order. An absent label equals an empty label. */
export function equalityKey(labels: Labels, names: string[]): string {
  return JSON.stringify(
    names.map((name) => (Object.prototype.hasOwnProperty.call(labels, name) ? (labels[name] ?? '') : ''))
  );
}

/** One numeric field of the query, with the key of its series. */
interface Pending {
  candidate: ReturnType<typeof indexFrames>['candidates'][number];
  labels: Labels;
  canonical: string;
  key: string;
}

interface Entry {
  series: Series;
  canonical: string;
  /** The merged samples of a key with several fields. Undefined: the series is final as built. */
  samples?: Map<number, number | null>;
}

/**
 * Index each numeric field of each frame of one query: a field is a series with its own labels and field config.
 * A frame with one numeric field and a frame with many (a wide frame, whose fields share the time column) give the
 * same series. The key of a series is its labels and its field name, so two fields with an equal key are one series,
 * in one frame or in two.
 * A key with one field uses the arrays of the frame as they are when the times rise with no repeat: indexFrames has
 * verified length and order, and the panel has copied the arrays at the data boundary. This path has no work for
 * each sample. A key with several fields, or with a repeated time, merges the samples by time.
 * A field that fails its checks gives `invalid-series` and an empty series: the other fields of its frame stay.
 * The report has each fault text once.
 */
export function indexSeries(frames: DataFrame[], refId: string): { series: Series[]; report: ReportEntry[] } {
  const report: ReportEntry[] = [];
  const pending: Pending[] = [];
  const fieldsOfKey = new Map<string, number>();
  for (const candidate of indexFrames(frames).candidates) {
    if (candidate.frame.refId !== refId) {
      continue;
    }
    const labels = candidate.field.labels ?? {};
    const names = Object.keys(labels).sort();
    const key = JSON.stringify([names.map((name) => [name, labels[name]]), candidate.field.name]);
    fieldsOfKey.set(key, (fieldsOfKey.get(key) ?? 0) + 1);
    pending.push({
      candidate,
      labels,
      canonical: names.map((name) => `${name}=${JSON.stringify(labels[name])}`).join(','),
      key,
    });
  }
  const entries = new Map<string, Entry>();
  const conflicts = new Set<string>();
  const faults = new Set<string>();
  for (const { candidate, labels, canonical, key } of pending) {
    const { field, fieldIndex, frameIndex } = candidate;
    if (fieldsOfKey.get(key) === 1 && !candidate.unsupported && candidate.strictTimes) {
      const times = candidate.timeField!.values;
      entries.set(key, {
        series: { refId, labels, field, frameIndex, fieldIndex, times, values: field.values as Array<number | null> },
        canonical,
      });
      continue;
    }
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        series: { refId, labels, field, frameIndex, fieldIndex, times: [], values: [] },
        canonical,
        samples: new Map(),
      };
      entries.set(key, entry);
    }
    if (candidate.unsupported) {
      // a fault of the time column is a fault of each numeric field of the frame: the report has each message once
      if (!faults.has(candidate.unsupported)) {
        faults.add(candidate.unsupported);
        report.push({ kind: 'invalid-series', refId, message: candidate.unsupported });
      }
      continue;
    }
    const samples = entry.samples!;
    candidate.timeField!.values.forEach((time, i) => {
      const value = field.values[i] as number | null;
      if (samples.has(time) && samples.get(time) !== value && !conflicts.has(key)) {
        conflicts.add(key);
        report.push({ kind: 'duplicate-series', refId, labels });
      }
      samples.set(time, value);
    });
  }
  const ordered = [...entries.values()].sort((a, b) =>
    a.canonical < b.canonical
      ? -1
      : a.canonical > b.canonical
        ? 1
        : a.series.frameIndex - b.series.frameIndex || a.series.fieldIndex - b.series.fieldIndex
  );
  const series = ordered.map(({ series, samples }) => {
    if (samples) {
      series.times = [...samples.keys()].sort((a, b) => a - b);
      series.values = series.times.map((time) => samples.get(time)!);
    }
    return series;
  });
  return { series, report };
}
