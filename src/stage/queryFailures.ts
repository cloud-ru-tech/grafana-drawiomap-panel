import type { DataQueryError, DataQueryRequest, ScopedVars } from '@grafana/data';
import type { DataQuery, DataSourceRef } from '@grafana/schema';
import { CAPACITY_QUERY_FAILED } from '../binding/capacity';
import type { ReportEntry } from '../binding/report';

/**
 * How the datasource of a query was resolved:
 * - `name`: Grafana resolved a human-readable display name.
 * - `panel`: the query has no datasource reference (`The panel datasource`).
 * - `raw`: Grafana could not resolve the reference; `datasource` holds the saved uid or type.
 */
export type DatasourceKind = 'name' | 'panel' | 'raw';

/** The datasource and the expression of one panel query. */
export interface QueryInfo {
  /** The resolved display name, `"The panel datasource"`, or the saved uid/type. */
  datasource: string;
  datasourceKind: DatasourceKind;
  /**
   * The query text with the dashboard variables applied (the PromQL or SQL filters), when the query has one. The
   * macros of the datasource (for example `$__rate_interval`) stay as written.
   */
  expression?: string;
}

/** One failed query: its refId and the error text of Grafana. */
export interface FailedQuery {
  refId: string;
  message: string;
  /** The error has no refId: the whole panel request failed, not this query alone. */
  requestWide?: boolean;
  /** No cell uses the query: its failure changes no cell. */
  unused?: boolean;
}

/** Classified cause of a failed query, matching the problem table. */
export type FailureCauseKind =
  | 'syntax'
  | 'expensive'
  | 'dns'
  | 'refused'
  | 'no-route'
  | 'timeout'
  | 'not-found'
  | 'unauthorized'
  | 'forbidden'
  | 'server-error'
  | 'other';

/** The failed queries of one datasource with one cause. */
export interface QueryFailure {
  datasource: string;
  datasourceKind: DatasourceKind | 'request-wide';
  causeKind: FailureCauseKind;
  /** HTTP 5xx code when present in a server-error message. */
  status?: number;
  /** True when any member failed with a request-wide error (no refId on the Grafana error). */
  requestWide?: boolean;
  /** The error text of the first failed query: the queries of a group usually share it. */
  details: string;
  queries: Array<{ refId: string; expression?: string; unused?: boolean }>;
}

/** The text fields that the common datasources use for the query (Prometheus, Loki, SQL, Graphite, Elasticsearch). */
const EXPRESSION_FIELDS = ['expr', 'query', 'rawSql', 'rawQuery', 'target', 'queryText'] as const;
/** A long expression is cut: the problem list is narrow. */
const MAX_EXPRESSION = 160;
/** A problem lists at most this many queries of one datasource; the rest is a count. */
export const MAX_FAILURE_QUERIES = 8;
/** The name of a group of queries that failed with one request-wide error, on more than one datasource. */
export const PANEL_REQUEST = 'A datasource of the panel';

const isRef = (v: unknown): v is DataSourceRef => !!v && typeof v === 'object';

/**
 * Describes the queries of a panel request: `name` gives the datasource name of a reference (the datasource service of
 * Grafana in the panel), `interpolate` applies the dashboard variables (with the scoped variables of the request). A
 * datasource given as a variable (`${ds}`) is named by the datasource that the variable selects.
 */
export function describeQueries(
  request: DataQueryRequest | undefined,
  name: (ref: DataSourceRef | string) => string | undefined,
  interpolate: (text: string, scopedVars?: ScopedVars) => string = (t) => t
): (refId: string) => QueryInfo {
  const targets = new Map<string, DataQuery>((request?.targets ?? []).map((t) => [t.refId, t]));
  const apply = (text: string) => interpolate(text, request?.scopedVars);
  const resolve = (ref: DataSourceRef | string): DataSourceRef | string => {
    if (typeof ref === 'string') {
      return ref.includes('$') ? apply(ref) : ref;
    }
    return ref.uid?.includes('$') ? { ...ref, uid: apply(ref.uid) } : ref;
  };
  return (refId) => {
    const target = targets.get(refId);
    const ref = target?.datasource ? resolve(target.datasource) : undefined;
    let datasource = 'The panel datasource';
    let datasourceKind: DatasourceKind = 'panel';
    if (ref) {
      const resolvedName = name(ref);
      if (resolvedName) {
        datasource = resolvedName;
        datasourceKind = 'name';
      } else {
        const rawRef = isRef(ref) ? (ref.uid ?? ref.type) : ref;
        if (rawRef) {
          datasource = rawRef;
          datasourceKind = 'raw';
        }
      }
    }
    const raw = EXPRESSION_FIELDS.map((f) => (target as unknown as Record<string, unknown> | undefined)?.[f]).find(
      (v): v is string => typeof v === 'string' && v.trim() !== ''
    );
    const text = raw === undefined ? undefined : apply(raw).replace(/\s+/g, ' ').trim();
    const expression = text && text.length > MAX_EXPRESSION ? `${text.slice(0, MAX_EXPRESSION - 1)}…` : text;
    return { datasource, datasourceKind, expression };
  };
}

/** An HTTP status in an error text: "status 502", "status code: 401", "HTTP 403", or a text that starts with it. */
function httpStatus(m: string): number | undefined {
  const found = /(?:status(?: code)?|http)[\s:=]*([45]\d\d)\b/.exec(m) ?? /^([45]\d\d)\b/.exec(m);
  return found ? Number(found[1]) : undefined;
}

/** Classifies a Grafana error text into a structured cause kind and optional HTTP 5xx status. */
export function classifyFailure(message: string): { kind: FailureCauseKind; status?: number } {
  const m = message.toLowerCase().trim();
  // a JSON parse error is a page that is not the datasource (a proxy error page), not a query text error
  if (/parse error|syntax error|bad_data|unexpected token|unparsed data|cannot parse/.test(m) && !/json/.test(m)) {
    return { kind: 'syntax' };
  }
  if (/query timed out|query processing would load too many|too many samples|query is too expensive/.test(m)) {
    return { kind: 'expensive' };
  }
  if (/no such host|enotfound|name or service not known|server misbehaving/.test(m)) {
    return { kind: 'dns' };
  }
  if (/connection refused|econnrefused/.test(m)) {
    return { kind: 'refused' };
  }
  if (/no route to host|network is unreachable|ehostunreach|enetunreach/.test(m)) {
    return { kind: 'no-route' };
  }
  if (/timeout|timed out|deadline exceeded|etimedout/.test(m)) {
    return { kind: 'timeout' };
  }
  if (/(data ?source|datasource).*(not found|does not exist)|plugin not found/.test(m)) {
    return { kind: 'not-found' };
  }
  const status = httpStatus(m);
  if (status === 401 || /\bunauthori[sz]ed\b|invalid api key|invalid username or password/.test(m)) {
    return { kind: 'unauthorized' };
  }
  if (status === 403 || /\bforbidden\b/.test(m)) {
    return { kind: 'forbidden' };
  }
  if ((status !== undefined && status >= 500) || /bad gateway|service unavailable|internal server error/.test(m)) {
    return status !== undefined && status >= 500 ? { kind: 'server-error', status } : { kind: 'server-error' };
  }
  return { kind: 'other' };
}

/**
 * The failed queries of a bind report, with the error of each from the panel data. A refId with an error of its own
 * gets that error. A refId that failed with an error that has no refId (or with no error text) gets the request-wide
 * error. Grafana 12.3 and 12.4 set only the deprecated `error` for a request that threw. A query of the request that
 * no cell uses is not in the report: its failure comes from the errors, marked `unused`.
 */
export function failedQueries(
  report: readonly ReportEntry[],
  data: { errors?: DataQueryError[]; error?: DataQueryError; request?: { targets?: DataQuery[] } }
): FailedQuery[] {
  const errors = [...(data.errors ?? []), ...(data.error ? [data.error] : [])];
  const out: FailedQuery[] = [];
  for (const entry of report) {
    if (entry.kind !== 'query-unavailable' || entry.state !== 'error') {
      continue;
    }
    const own = errors.find((e) => e.refId === entry.refId);
    const wide = errors.find((e) => !e.refId);
    out.push(
      own
        ? { refId: entry.refId, message: own.message ?? entry.message }
        : { refId: entry.refId, message: wide?.message ?? entry.message, requestWide: true }
    );
  }
  const reported = new Set(report.flatMap((entry) => (entry.kind === 'query-unavailable' ? [entry.refId] : [])));
  const wide = errors.find((e) => !e.refId);
  const targets = data.request?.targets ?? [];
  // A Grafana expression and its inputs: a failed input fails the expression, and the expression warns if it is used.
  const expressions = targets.filter(isExpression);
  const inputs = new Set(expressions.flatMap(expressionInputs));
  for (const target of targets) {
    if (target.hide || reported.has(target.refId) || isExpression(target) || inputs.has(target.refId)) {
      continue;
    }
    const own = errors.find((e) => e.refId === target.refId);
    if (own) {
      out.push({ refId: target.refId, message: own.message ?? 'Query failed', unused: true });
    } else if (wide) {
      out.push({ refId: target.refId, message: wide.message ?? 'Query failed', requestWide: true, unused: true });
    }
  }
  return out;
}

/** A Grafana server-side expression (math, reduce, resample, classic condition). */
const isExpression = (t: DataQuery) => {
  const ds = t.datasource;
  return typeof ds === 'string' ? ds === '__expr__' : ds?.uid === '__expr__' || ds?.type === '__expr__';
};

/**
 * The refIds that an expression reads: `$A` and `${A}` in its text, the plain refId of a reduce or a resample, and the
 * queries of a classic condition.
 */
function expressionInputs(t: DataQuery): string[] {
  const { expression: text, conditions } = t as unknown as {
    expression?: unknown;
    conditions?: Array<{ query?: { params?: unknown[] } }>;
  };
  const classic = (conditions ?? []).flatMap((c) =>
    (c.query?.params ?? []).filter((p): p is string => typeof p === 'string')
  );
  if (typeof text !== 'string') {
    return classic;
  }
  const refs = [...text.matchAll(/\$\{?([A-Za-z0-9_-]+)\}?/g)].map((m) => m[1]);
  return [...classic, ...(refs.length ? refs : [text.trim()])];
}

/**
 * Groups failed queries by datasource and cause, in the order of their first query. A datasource that is down gives
 * one group, not one line for each query. A request-wide error names no datasource when its queries use more than one:
 * it does not tell which datasource failed.
 */
export function groupQueryFailures(failed: readonly FailedQuery[], info: (refId: string) => QueryInfo): QueryFailure[] {
  const wideSources = new Set(failed.filter((f) => f.requestWide).map((f) => info(f.refId).datasource));
  const groups = new Map<string, QueryFailure>();
  for (const { refId, message, requestWide, unused } of failed) {
    const described = info(refId);
    const multiSourceWide = !!requestWide && wideSources.size > 1;
    const datasource = multiSourceWide ? PANEL_REQUEST : described.datasource;
    const datasourceKind = multiSourceWide ? 'request-wide' : described.datasourceKind;
    const { kind: causeKind, status } = classifyFailure(message);
    const key = JSON.stringify([datasourceKind, datasource, causeKind, status ?? null]);
    let group = groups.get(key);
    if (!group) {
      group = {
        datasource,
        datasourceKind,
        causeKind,
        ...(status === undefined ? {} : { status }),
        ...(requestWide ? { requestWide: true } : {}),
        details: message,
        queries: [],
      };
      groups.set(key, group);
    } else if (requestWide) {
      group.requestWide = true;
    }
    if (!group.queries.some((q) => q.refId === refId)) {
      group.queries.push({ refId, expression: described.expression, ...(unused ? { unused } : {}) });
    }
  }
  return [...groups.values()];
}

/**
 * The entries of a bind report that keep their own problem: the failed queries have their grouped problems, and a
 * `capacity-fallback` "query failed" says the same again.
 */
export const otherEntries = (report: readonly ReportEntry[], failed: readonly FailedQuery[]): ReportEntry[] =>
  report.filter(
    (entry) =>
      !(entry.kind === 'query-unavailable' && entry.state === 'error') &&
      !(failed.length && entry.kind === 'capacity-fallback' && entry.reason === CAPACITY_QUERY_FAILED)
  );
