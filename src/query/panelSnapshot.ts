import { LoadingState, type PanelData } from '@grafana/data';
import { copyFrames } from './boundary';
import type { QuerySnapshot } from './snapshot';

const snapshots = new WeakMap<PanelData, Map<string, QuerySnapshot>>();

/**
 * The eager panel data as a snapshot, one object per `(data, refId)`: every reader of the same data gets the same
 * object. The frames of the refId are the boundary copy.
 */
export function panelSnapshot(data: PanelData, refId: string): QuerySnapshot {
  let cache = snapshots.get(data);
  if (!cache) {
    cache = new Map();
    snapshots.set(data, cache);
  }
  const seen = cache.get(refId);
  if (seen) {
    return seen;
  }
  const snapshot = read(data, refId);
  cache.set(refId, snapshot);
  return snapshot;
}

/** Interpret eager data consistently without copying Grafana's formatted fields. */
function read(data: PanelData, refId: string): QuerySnapshot {
  // Grafana 12.3 and 12.4 (runRequest.ts) still set only `error`, not `errors`, for a thrown request error
  // (catchError) and for a response packet that has only `error`. Reading both is needed.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const errors = [...(data.errors ?? []), ...(data.error ? [data.error] : [])];
  // A refId-specific failure belongs to that query. Error without details is request-wide.
  if (
    errors.some((error) => !error.refId || error.refId === refId) ||
    (data.state === LoadingState.Error && !errors.length)
  ) {
    return { state: 'error', message: 'Panel query failed.' };
  }
  // During a refresh Grafana keeps the last series. Show them; only the first load has no series.
  // Before the first result of a panel that "Draw before data" opened, the panel boundary (`beforeFirstResult`) gives
  // NotStarted instead of the placeholder of scenes.
  const loading = data.state === LoadingState.Loading || data.state === LoadingState.NotStarted;
  if (loading && !data.series.length) {
    return { state: 'loading' };
  }
  const frames = data.series.filter((frame) => frame.refId === refId);
  return frames.length ? { state: 'ready', frames: copyFrames(frames) } : { state: 'empty' };
}
