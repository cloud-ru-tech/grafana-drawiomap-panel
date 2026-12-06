import { LoadingState, type DataFrame, type DataQueryError, type PanelData } from '@grafana/data';
import type { DataQuery } from '@grafana/schema';
import { copyFrames } from './boundary';
import { indexSeries } from './seriesIndex';
import type { QuerySnapshot } from './snapshot';
import { cadenceOf, queryRange, type QueryRange } from './timing';

/** The message of a failed query when Grafana gives none. */
export const PANEL_QUERY_FAILED = 'Panel query failed.';

export interface PanelErrors {
  /** The first error of each query. */
  byRefId: Map<string, DataQueryError>;
  /** The first error with no refId. It fails each query that has no error of its own. */
  requestWide?: DataQueryError;
}

/**
 * The one reader of the errors of a result. Grafana 12.3 and 12.4 (runRequest.ts) set only the deprecated `error`,
 * not `errors`, for a request that threw and for a response packet that has only `error`. Reading both is needed.
 */
export function panelErrors(data: { errors?: DataQueryError[]; error?: DataQueryError }): PanelErrors {
  const byRefId = new Map<string, DataQueryError>();
  let requestWide: DataQueryError | undefined;
  for (const error of [...(data.errors ?? []), ...(data.error ? [data.error] : [])]) {
    if (!error.refId) {
      requestWide ??= error;
    } else if (!byRefId.has(error.refId)) {
      byRefId.set(error.refId, error);
    }
  }
  return { byRefId, requestWide };
}

export function queryTargets(targets: readonly DataQuery[] = []): Map<string, DataQuery> {
  return new Map(targets.map((target) => [target.refId, target]));
}

/** The text fields that the common datasources use for the query (Prometheus, Loki, SQL, Graphite, Elasticsearch). */
const EXPRESSION_FIELDS = ['expr', 'query', 'rawSql', 'rawQuery', 'target', 'queryText'] as const;

export function expressionOf(target: DataQuery | undefined): string | undefined {
  const fields = target as Record<string, unknown> | undefined;
  return EXPRESSION_FIELDS.map((name) => fields?.[name]).find(
    (value): value is string => typeof value === 'string' && value.trim() !== ''
  );
}

/**
 * One query of the panel data. The frames are the boundary copy and the series are their index: both are made once
 * for each data object, so every bind, card and editor read of the same data shares them.
 */
export type PanelQuery = QuerySnapshot &
  ReturnType<typeof indexSeries> & {
    /** The boundary copy of the frames of the query. Empty when the query failed or has no frames. */
    frames: DataFrame[];
    /** A target with `instant` and no `range` is never stale (spec 3.5 step 3). */
    instant: boolean;
    /** Found on first read: without a request step it scans every sample of every series. */
    readonly cadenceMs?: number;
    expression?: string;
    datasource?: DataQuery['datasource'];
  };

export interface PanelQueries {
  /** The refIds of the panel targets. Without a request, the refIds of the loaded frames. */
  refIds: string[];
  has(refId: string): boolean;
  /** False without a request: a binding may then refer to a query whose first frame has yet to arrive. */
  hasTargets: boolean;
  query(refId: string): PanelQuery;
  errors: PanelErrors;
  /** The end of the time range for the stale check, read on first use. */
  readonly range: QueryRange;
}

function readPanel(data: PanelData): PanelQueries {
  const targets = queryTargets(data.request?.targets);
  const framesByRefId = new Map<string, DataFrame[]>();
  for (const frame of data.series) {
    if (frame.refId) {
      const frames = framesByRefId.get(frame.refId);
      if (frames) {
        frames.push(frame);
      } else {
        framesByRefId.set(frame.refId, [frame]);
      }
    }
  }
  const known = data.request ? targets : framesByRefId;
  const errors = panelErrors(data);
  // A refresh keeps the last frames, so only a query with no frame is loading (A18): the first load, a stream.
  const loading = [LoadingState.Loading, LoadingState.NotStarted, LoadingState.Streaming].includes(data.state);
  const queries = new Map<string, PanelQuery>();
  let range: QueryRange | undefined;
  return {
    refIds: [...known.keys()].filter(Boolean),
    has: (refId) => known.has(refId),
    hasTargets: !!data.request,
    errors,
    get range() {
      range ??= queryRange(data.timeRange, data.request?.startTime);
      return range;
    },
    query(refId) {
      const seen = queries.get(refId);
      if (seen) {
        return seen;
      }
      const target = targets.get(refId);
      // An error with the refId belongs to that query. An error state without details is request-wide.
      const error = errors.byRefId.get(refId) ?? errors.requestWide;
      const failed = !!error || (data.state === LoadingState.Error && !errors.byRefId.size);
      const frames = failed ? [] : copyFrames(framesByRefId.get(refId) ?? []);
      const indexed = frames.length ? indexSeries(frames, refId) : { series: [], report: [] };
      let cadence: { ms: number | undefined } | undefined;
      const query: PanelQuery = {
        ...(failed
          ? { state: 'error', message: error?.message ?? PANEL_QUERY_FAILED }
          : { state: frames.length ? 'ready' : loading ? 'loading' : 'empty' }),
        frames,
        ...indexed,
        instant:
          !!target && 'instant' in target && target.instant === true && !('range' in target && target.range === true),
        get cadenceMs() {
          cadence ??= { ms: cadenceOf(refId, data.request, indexed.series) };
          return cadence.ms;
        },
        expression: expressionOf(target),
        datasource: target?.datasource,
      };
      queries.set(refId, query);
      return query;
    },
  };
}

/** A query that completed an earlier load keeps its empty result during a refresh: it does not flicker to loading. */
function settledView(model: PanelQueries, settled: ReadonlySet<string>): PanelQueries {
  const queries = new Map<string, PanelQuery>();
  return {
    refIds: model.refIds,
    has: model.has,
    hasTargets: model.hasTargets,
    errors: model.errors,
    get range() {
      return model.range;
    },
    query(refId) {
      const query = model.query(refId);
      if (query.state !== 'loading' || !settled.has(refId)) {
        return query;
      }
      let empty = queries.get(refId);
      if (!empty) {
        empty = { ...query, state: 'empty' };
        queries.set(refId, empty);
      }
      return empty;
    },
  };
}

const models = new WeakMap<PanelData, { model: PanelQueries; views: WeakMap<ReadonlySet<string>, PanelQueries> }>();

/**
 * The one read model of the panel data: one object for each data object, and one view of it for each settled set.
 * The key is the data object. `beforeFirstResult` gives a copy of the placeholder of scenes, so the placeholder and
 * the copy have different readings (ADR 0004). A streaming datasource appends to the arrays of a packet in place:
 * the model reads the boundary copy, made once for each query.
 */
export function panelQueries(data: PanelData, settled?: ReadonlySet<string>): PanelQueries {
  let cached = models.get(data);
  if (!cached) {
    cached = { model: readPanel(data), views: new WeakMap() };
    models.set(data, cached);
  }
  const { model, views } = cached;
  // Before the first packet of a panel that drew before its data (NotStarted, no series), every query is loading.
  const firstLoad = data.state === LoadingState.NotStarted && !data.series.length;
  if (!settled?.size || firstLoad || data.state === LoadingState.Done || data.state === LoadingState.Error) {
    return model;
  }
  let view = views.get(settled);
  if (!view) {
    view = settledView(model, settled);
    views.set(settled, view);
  }
  return view;
}

/**
 * The refIds that completed a load with this data (`Done`, `Streaming` or `Error`), also those with no frames. With
 * them a later refresh keeps a previous empty result, and a query that waits for its first result stays loading.
 */
export function settledRefIds(data: PanelData): string[] {
  if (![LoadingState.Done, LoadingState.Streaming, LoadingState.Error].includes(data.state)) {
    return [];
  }
  const model = panelQueries(data);
  return model.hasTargets ? model.refIds : [...model.refIds, ...model.errors.byRefId.keys()];
}

/**
 * The settled set after `data`. It drops a refId that left the targets, so a query that is removed and added again
 * starts a first load. It gives `settled` itself when nothing changes.
 */
export function updateSettled(settled: ReadonlySet<string>, data: PanelData): ReadonlySet<string> {
  const model = panelQueries(data);
  const keep = (refId: string) => !model.hasTargets || model.has(refId);
  const incoming = settledRefIds(data);
  if ([...settled].every(keep) && incoming.every((refId) => settled.has(refId))) {
    return settled;
  }
  return new Set([...settled].filter(keep).concat(incoming));
}
