import type { StaleAge, StatusProblemKind } from '../binding/status';
import {
  failedQueries,
  groupQueryFailures,
  MAX_FAILURE_QUERIES,
  type FailedQuery,
  type QueryFailure,
} from './queryFailures';
import { failureCells, failureKey, inIndex } from './problemCells';
import {
  counted,
  DEFAULT_SUBRANK,
  exprSentence,
  have,
  isAre,
  lit,
  partsToText,
  prose,
  queryRef,
  sortProblems,
  ensurePeriod,
  type BuildProblemsInput,
  type ProblemDetailPart,
  type ProblemGroup,
  type ProblemItem,
  type ProblemSeverity,
  type RankedProblem,
  type StaleAgeInfo,
} from './types';

/** The order of the status kinds inside one severity. */
const STATUS_SUBRANK: Partial<Record<StatusProblemKind, number>> = {
  down: 0,
  critical: 1,
  'no-data-down': 2,
  warning: 3,
  'no-data-nodata': 4,
  'no-value': 5,
  'partial-no-value': 6,
  stale: 7,
  'missing-timestamp': 8,
};

/** Severity and group for cell status kinds that appear in the problem list (and in `docs/guide/problems.md`). */
export const STATUS_META: Partial<Record<StatusProblemKind, { severity: ProblemSeverity; group: ProblemGroup }>> = {
  down: { severity: 'error', group: 'data' },
  critical: { severity: 'error', group: 'data' },
  warning: { severity: 'warning', group: 'data' },
  stale: { severity: 'stale', group: 'data' },
  'no-data-down': { severity: 'error', group: 'data' },
  'no-data-nodata': { severity: 'warning', group: 'data' },
  'no-value': { severity: 'warning', group: 'data' },
  'partial-no-value': { severity: 'warning', group: 'data' },
  'missing-timestamp': { severity: 'warning', group: 'setup' },
};

/** The cells of one cell-status problem: one severity, one status kind, one query. */
export interface StatusGroup {
  key: string;
  kind: StatusProblemKind;
  severity: ProblemSeverity;
  group: ProblemGroup;
  refId: string;
  cells: string[];
  examples: string[];
  /** the age of the cell with the oldest sample, for a stale group */
  oldest?: StaleAge;
}

/**
 * Groups the cell statuses of one problem group (Q7). A group with no cell in the diagram index is not in the result.
 * `noDataCells`: the cells of the `status:no-data-*` kinds of the group.
 */
export function statusGroups(
  cells: BuildProblemsInput['bound']['cells'],
  index: BuildProblemsInput['index'],
  group: ProblemGroup
): { groups: StatusGroup[]; noDataCells: Set<string> } {
  const groups = new Map<string, StatusGroup>();
  const seen = new Map<string, Set<string>>();
  const noDataCells = new Set<string>();
  for (const [cellId, cell] of cells) {
    const status = cell.patch?.status;
    const kind = status && status.state !== 'normal' ? status.kind : undefined;
    const meta = kind ? STATUS_META[kind] : undefined;
    if (!status || !kind || !meta || meta.group !== group) {
      continue;
    }
    const key = JSON.stringify(['status', meta.severity, kind, status.refId]);
    let acc = groups.get(key);
    if (!acc) {
      acc = { key, kind, ...meta, refId: status.refId, cells: [], examples: [] };
      groups.set(key, acc);
      seen.set(key, new Set());
    }
    if (index.has(cellId)) {
      acc.cells.push(cellId);
    }
    if (kind === 'no-data-down' || kind === 'no-data-nodata') {
      noDataCells.add(cellId);
    }
    const example =
      (kind === 'critical' || kind === 'warning') && status.text && status.text !== '–'
        ? status.text
        : kind === 'partial-no-value' && status.partial
          ? `${status.partial.empty} of ${status.partial.total} empty`
          : undefined;
    if (example !== undefined && !seen.get(key)!.has(example)) {
      seen.get(key)!.add(example);
      acc.examples.push(example);
    } else if (kind === 'stale' && status.stale && (!acc.oldest || status.stale.sampleAt < acc.oldest.sampleAt)) {
      acc.oldest = status.stale;
    }
  }
  return { groups: [...groups.values()].filter((g) => g.cells.length > 0), noDataCells };
}

/**
 * The problem of a status group: the key, the severity, the cells and the sort subrank. Details that are one verbatim
 * text stay a string; details with plugin prose keep their parts.
 */
export function statusProblem(
  acc: StatusGroup,
  summary: string,
  details: string | readonly ProblemDetailPart[],
  extra: Pick<ProblemItem, 'stale' | 'staleExpression'> = {}
): RankedProblem {
  return {
    item: {
      key: acc.key,
      summary,
      ...(typeof details === 'string' ? { details } : { details: partsToText(details), detailParts: details }),
      severity: acc.severity,
      group: acc.group,
      scope: 'cell',
      cells: acc.cells,
      ...(extra.stale ? { stale: extra.stale } : {}),
      ...(extra.staleExpression ? { staleExpression: extra.staleExpression } : {}),
    },
    subrank: STATUS_SUBRANK[acc.kind] ?? 99,
  };
}

function examplesText(values: readonly string[], max = 3): string {
  if (!values.length) {
    return '';
  }
  const shown = values.slice(0, max);
  const more = values.length - shown.length;
  return more > 0 ? ` (for example ${shown.join(', ')}, and ${more} more)` : ` (for example ${shown.join(', ')})`;
}

/** The author hint of a no-data status in panel edit. */
const MATCH_HINT = prose(' Compare the labels in `match` with the attributes of these cells.');

/** The text of one data status group. */
function formatDataStatus(
  acc: StatusGroup,
  input: Pick<BuildProblemsInput, 'queryInfo' | 'editing' | 'data'>
): RankedProblem | undefined {
  const n = acc.cells.length;
  const info = input.queryInfo(acc.refId);
  const q = queryRef(acc.refId, info);
  const Q = queryRef(acc.refId, info, true);
  const expr = exprSentence(info);
  const one = (summary: string, details: string, hint = false) =>
    statusProblem(acc, summary, hint && input.editing ? [lit(details), MATCH_HINT] : details);
  switch (acc.kind) {
    case 'down':
      return one(
        `${counted(n, 'cell')} ${isAre(n)} down: ${q}`,
        `The value of ${q} for these cells is "Down".${expr} Examine the devices or links that the diagram shows as down.`
      );
    case 'critical':
      return one(
        `${counted(n, 'cell')} ${isAre(n)} critical: ${q}`,
        `The values are in the red range of the panel thresholds${examplesText(acc.examples)}.${expr} Examine the devices or links that the diagram shows in red.`
      );
    case 'warning':
      return one(
        `${counted(n, 'cell')} ${isAre(n)} at the warning level: ${q}`,
        `The values are in the orange or yellow range of the panel thresholds${examplesText(acc.examples)}.${expr} Examine the devices or links that the diagram shows in orange or yellow.`
      );
    case 'stale': {
      const summary = `${counted(n, 'cell')} ${n === 1 ? 'shows' : 'show'} old data: ${q}`;
      const details = `The last value is older than the freshness limit.${expr} Make sure that the datasource still receives new data for these cells.`;
      if (!acc.oldest) {
        return statusProblem(acc, summary, details);
      }
      const { sampleAt, freshnessMs, relativeRange, lagMs } = acc.oldest;
      const rangeTo = input.data.timeRange?.to?.valueOf() ?? Date.now();
      const stale: StaleAgeInfo = { sampleAt, freshnessMs, relativeRange, rangeTo, ...(lagMs ? { lagMs } : {}) };
      return statusProblem(acc, summary, details, { stale, staleExpression: info.expression });
    }
    case 'no-data-down':
      return one(
        `${counted(n, 'cell')} ${isAre(n)} down (no data): ${q}`,
        `${Q} returned no data for these cells. This panel shows a cell with no data as down.${expr} Examine the devices that the diagram shows as down.`,
        true
      );
    case 'no-data-nodata':
      return one(
        `${counted(n, 'cell')} ${have(n)} no data: ${q}`,
        `${Q} returned no data for these cells in the time range.${expr} Select a longer time range.`,
        true
      );
    case 'no-value':
      return one(
        `${counted(n, 'cell')} ${have(n)} no value: ${q}`,
        `${Q} returned data for these cells, but each value is empty.${expr} Select a longer time range.`
      );
    case 'partial-no-value':
      return one(
        `${counted(n, 'cell')} ${have(n)} incomplete data: ${q}`,
        `Some values of ${q} for these cells are empty, so the panel shows no status for them${examplesText(acc.examples)}.${expr} Select a longer time range.`
      );
    default:
      return undefined;
  }
}

function failureSubject(f: QueryFailure): { upper: string; lower: string } {
  const k = f.queries.length;
  if (f.datasourceKind === 'name') {
    return { upper: f.datasource, lower: f.datasource };
  }
  if (f.datasourceKind === 'panel') {
    return { upper: 'The panel datasource', lower: 'the panel datasource' };
  }
  const ref = k === 1 ? `query ${f.queries[0].refId}` : `${k} queries`;
  return { upper: `The datasource of ${ref}`, lower: `the datasource of ${ref}` };
}

function failureQueryList(queries: QueryFailure['queries']): string {
  const shown = queries
    .slice(0, MAX_FAILURE_QUERIES)
    .map((q) => (q.expression ? `query ${q.refId}: ${q.expression}` : `query ${q.refId}`));
  const more = queries.length - shown.length;
  if (more > 0) {
    shown.push(`and ${more} more`);
  }
  return shown.length === 1 ? `Queries: ${shown[0]}.` : `Queries:\n${shown.map((line) => `• ${line}`).join('\n')}`;
}

/** The short line, the cause and the fix of a failure cause. */
function failureText(f: QueryFailure, tail: string): { summary: string; cause: string; action: string } {
  const k = f.queries.length;
  const subject = failureSubject(f);
  const which = k === 1 ? `query ${f.queries[0]?.refId ?? ''}` : `${k} queries`;
  switch (f.causeKind) {
    case 'syntax':
      return {
        summary: `${subject.upper} rejects ${which}${tail}`,
        cause: `${subject.upper} did not accept the text of the query.`,
        action: 'Correct the query text in panel edit.',
      };
    case 'expensive':
      return {
        summary: `${subject.upper} stops ${which}${tail}`,
        cause: `${subject.upper} stopped the query at its time limit or sample limit.`,
        action: 'Select a shorter time range.',
      };
    case 'dns':
      return {
        summary: `${subject.upper} is not reachable${tail}`,
        cause: `Grafana cannot find the host of ${subject.lower}.`,
        action: 'Make sure that the URL in the datasource settings is correct.',
      };
    case 'refused':
      return {
        summary: `${subject.upper} is not reachable${tail}`,
        cause: `${subject.upper} refused the connection.`,
        action: 'Make sure that the datasource server is in operation.',
      };
    case 'no-route':
      return {
        summary: `${subject.upper} is not reachable${tail}`,
        cause: `Grafana has no network route to ${subject.lower}.`,
        action: 'Examine the network between Grafana and the datasource server.',
      };
    case 'timeout':
      return {
        summary: `${subject.upper} does not answer${tail}`,
        cause: `${subject.upper} did not answer in time.`,
        action: 'Make sure that the datasource server is in operation.',
      };
    case 'not-found': {
      const saved = f.datasourceKind !== 'panel' && f.datasource ? ` (saved datasource: ${f.datasource})` : '';
      return {
        summary: `Datasource of ${which} not found${tail}`,
        cause: `Grafana has no datasource or plugin for the query${saved}.`,
        action: `Select an available datasource for ${k === 1 ? which : 'these queries'} in panel edit.`,
      };
    }
    case 'unauthorized':
      return {
        summary: `${subject.upper} refuses access (401)${tail}`,
        cause: `${subject.upper} did not accept the credentials of Grafana.`,
        action: 'Correct the credentials in the datasource settings.',
      };
    case 'forbidden':
      return {
        summary: `${subject.upper} refuses access (403)${tail}`,
        cause: `The account that Grafana uses has no permission on ${subject.lower}.`,
        action: 'Give the account permission to read.',
      };
    case 'server-error':
      return {
        summary: `${subject.upper} server error${f.status !== undefined ? ` (${f.status})` : ''}${tail}`,
        cause: `${subject.upper} returned a server error.`,
        action: 'Examine the datasource server logs.',
      };
    case 'other':
      return {
        summary: `${subject.upper} cannot run ${k === 1 ? which : 'queries'}${tail}`,
        cause: `${subject.upper} returned an error.`,
        action: 'Run the query in Explore to see the full error.',
      };
  }
}

/** Formats one grouped used-query failure (`query-failure:*` or `query-failure:request-wide`). */
export function formatQueryFailure(f: QueryFailure, cells: readonly string[]): ProblemItem {
  const tail = cells.length > 0 ? `: ${counted(cells.length, 'cell')} ${have(cells.length)} no data` : '';
  const errorText = ensurePeriod(f.details);
  const errorLine = errorText ? [`Error: ${errorText}`] : [];
  const text =
    f.datasourceKind === 'request-wide'
      ? {
          summary: `The panel request failed${tail}`,
          cause: 'The request of the panel failed with one error that names no query.',
          action: 'Run each query in Explore to find the one that fails.',
        }
      : failureText(f, tail);
  return {
    key: failureKey(f),
    summary: text.summary,
    details: [text.cause, failureQueryList(f.queries), ...errorLine, text.action].join('\n'),
    severity: 'error',
    group: 'data',
    scope: 'panel',
    cells,
  };
}

/** The data problems before the sort, the failed queries and the cells of the no-data statuses. */
export interface DataProblems {
  ranked: RankedProblem[];
  failed: FailedQuery[];
  /** True when a used query failed with a request-wide error: an unused query then has no failure of its own. */
  requestWide: boolean;
  /** The cells that show a `status:no-data-*` problem. */
  noDataCells: ReadonlySet<string>;
}

/**
 * The data problems of the panel: each viewer sees them, unless `showData` is false. The failed queries that a cell
 * uses, grouped by datasource and cause, then the cell statuses grouped by severity, kind and query.
 */
export function collectDataProblems(input: Omit<BuildProblemsInput, 'config'>): DataProblems {
  const { bound, index, data, queryInfo, showData } = input;
  const failed = failedQueries(bound.report, data);
  const usedFailures = groupQueryFailures(
    failed.filter((f) => !f.unused),
    queryInfo
  );
  const requestWide = usedFailures.some((f) => f.requestWide);
  if (!showData) {
    return { ranked: [], failed, requestWide, noDataCells: new Set() };
  }
  const ranked: RankedProblem[] = usedFailures.map((f) => ({
    item: formatQueryFailure(f, inIndex(failureCells(f, bound.cells), index)),
    subrank: DEFAULT_SUBRANK,
  }));
  const { groups, noDataCells } = statusGroups(bound.cells, index, 'data');
  for (const acc of groups) {
    const problem = formatDataStatus(acc, input);
    if (problem) {
      ranked.push(problem);
    }
  }
  return { ranked, failed, requestWide, noDataCells };
}

/**
 * The ordered data problems of the problem icon: view mode shows only these. Panel edit adds the setup problems
 * (`buildProblems` in `setupProblems.ts`, an edit-only chunk).
 */
export function buildDataProblems(input: Omit<BuildProblemsInput, 'config'>): ProblemItem[] {
  return sortProblems(collectDataProblems(input).ranked);
}
