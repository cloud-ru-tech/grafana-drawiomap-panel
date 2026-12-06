import type { GrafanaTheme2, PanelData } from '@grafana/data';
import type { BindResultV4 } from '../binding/bindV4';
import { DEFAULT_STALE_COLOR } from '../binding/color';
import type { ReportEntry } from '../binding/report';
import type { Use } from '../binding/uses';
import type { ConfigV4 } from '../model/v4';
import { parsePath } from '../model/yamlPath';
import type { CellIndex, PatchMap, StatusProblemKind } from '../types';
import {
  failedQueries,
  groupQueryFailures,
  MAX_FAILURE_QUERIES,
  otherEntries,
  type QueryFailure,
  type QueryInfo,
} from './queryFailures';
import {
  counted,
  groupIdentity,
  groupReport,
  have,
  isAre,
  reportEntrySummary,
  reportUse,
  type ReportGroup,
} from './reportView';
import { failureCells, failureKey, groupCells, inIndex } from './warningCells';

export type ProblemSeverity = 'error' | 'warning' | 'stale';
export type ProblemGroup = 'data' | 'setup';
export type ProblemScope = 'panel' | 'cell';

/** Metadata for a stale-data problem so the list computes `{age}` at render time. */
export interface StaleAgeInfo {
  sampleAt: number;
  freshnessMs: number;
  relativeRange: boolean;
  rangeTo: number;
  /** Shift between request start time and range end in ms on a relative range. */
  lagMs?: number;
}

/**
 * One segment of problem details.
 * - `prose`: plugin-written text where backtick spans render as inline `<code>`.
 * - `code`: one inline `<code>` token whose text stays verbatim even when it contains backticks.
 * - `literal`: user or datasource text (expressions, errors, labels) rendered verbatim with no backtick parsing.
 */
export interface ProblemDetailPart {
  text: string;
  kind: 'prose' | 'code' | 'literal';
}

/** One problem shown by the problem icon and problem list. */
export interface ProblemItem {
  /** Stable identity across a refresh (no counts or dynamic age). */
  key: string;
  /** Alternate identities from merged report groups, for `useRowHighlight`. */
  ids?: readonly string[];
  /** Short line shown in the tooltip and list row. */
  summary: string;
  /** Cause and fix shown in the disclosure (for stale problems, call `formatProblemDetails` at render time). */
  details: string;
  /** Structured parts separating plugin prose from verbatim user/datasource text. */
  detailParts?: readonly ProblemDetailPart[];
  severity: ProblemSeverity;
  group: ProblemGroup;
  scope: ProblemScope;
  /** Cells in the diagram index that this problem affects (lights on hover or focus). */
  cells: readonly string[];
  /** Present on `status:stale` when sample time and freshness limit are known. */
  stale?: StaleAgeInfo;
  /** Expression text for `status:stale`, inserted when `formatProblemDetails` builds the details. */
  staleExpression?: string;
}

export interface BuildProblemsInput {
  patches: PatchMap;
  bound: Pick<BindResultV4, 'report' | 'uses'>;
  config: ConfigV4 | null;
  index: CellIndex;
  data: Pick<PanelData, 'errors' | 'error' | 'request' | 'timeRange'>;
  queryInfo: (refId: string) => QueryInfo;
  legacyRules: number;
  /** Panel edit shows setup problems and adds author guidance to no-data status details. */
  editing: boolean;
  /** The Show problems option (default true). Off hides data problems; panel edit still shows setup problems. */
  showData: boolean;
}

const SEVERITY_RANK: Record<ProblemSeverity, number> = { error: 0, warning: 1, stale: 2 };
const SCOPE_RANK: Record<ProblemScope, number> = { panel: 0, cell: 1 };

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

/** Worst severity among the problems: error, then warning, then stale. */
export function worstSeverity(problems: ReadonlyArray<Pick<ProblemItem, 'severity'>>): ProblemSeverity {
  let worst: ProblemSeverity = 'stale';
  for (const p of problems) {
    if (SEVERITY_RANK[p.severity] < SEVERITY_RANK[worst]) {
      worst = p.severity;
      if (worst === 'error') {
        return worst;
      }
    }
  }
  return worst;
}

/** Theme colour for a problem severity: error text, warning text, or the panel stale colour. */
export function problemColor(severity: ProblemSeverity, theme: GrafanaTheme2, staleColor?: string): string {
  if (severity === 'error') {
    return theme.colors.error.text;
  }
  if (severity === 'warning') {
    return theme.colors.warning.text;
  }
  return staleColor || DEFAULT_STALE_COLOR;
}

/** Compact human duration for stale sample age and freshness limit (for example `45s`, `5m`, `2h 15m`, `3d`). */
export function formatDuration(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  if (clamped === 0) {
    return '0s';
  }
  if (clamped < 1000) {
    return `${clamped}ms`;
  }
  const totalSec = Math.round(clamped / 1000);
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) {
    return sec > 0 ? `${totalMin}m ${sec}s` : `${totalMin}m`;
  }
  const totalHours = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (totalHours < 24) {
    return min > 0 ? `${totalHours}h ${min}m` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

const prose = (text: string): ProblemDetailPart => ({ text, kind: 'prose' });
const code = (text: string): ProblemDetailPart => ({ text, kind: 'code' });
const lit = (text: string): ProblemDetailPart => ({ text, kind: 'literal' });

function partsToText(parts: readonly ProblemDetailPart[]): string {
  return parts.map((p) => (p.kind === 'code' ? `\`${p.text}\`` : p.text)).join('');
}

/**
 * Returns the structured detail parts of a problem so UI renderers can format plugin prose without altering backticks
 * in user or datasource text (expressions, errors, labels).
 */
export function formatProblemParts(problem: ProblemItem, now = Date.now()): readonly ProblemDetailPart[] {
  if (problem.stale) {
    const { sampleAt, freshnessMs, relativeRange, rangeTo, lagMs = 0 } = problem.stale;
    const age = formatDuration(Math.max(0, (relativeRange ? now - lagMs : rangeTo) - sampleAt));
    const limit = formatDuration(freshnessMs);
    const lead = relativeRange
      ? `The last value is ${age} old. The limit is ${limit}.`
      : `The last value is ${age} before the end of the time range. The limit is ${limit}.`;
    const parts: ProblemDetailPart[] = [lit(lead)];
    if (problem.staleExpression) {
      parts.push(lit(` Expression: ${ensurePeriod(problem.staleExpression)}`));
    }
    parts.push(lit(' Make sure that the datasource still receives new data for these cells.'));
    return parts;
  }
  return problem.detailParts ?? [lit(problem.details)];
}

/**
 * Returns the details text of a problem. For a `status:stale` problem with sample time and freshness limit, computes
 * `{age}` at render time from `now` (relative range) or `rangeTo` (absolute range).
 */
export function formatProblemDetails(problem: ProblemItem, now = Date.now()): string {
  if (!problem.stale) {
    return problem.details;
  }
  return partsToText(formatProblemParts(problem, now));
}

function ensurePeriod(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return '';
  }
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function queryRef(refId: string, info: QueryInfo, capitalize = false): string {
  const word = capitalize ? 'Query' : 'query';
  return info.datasourceKind === 'name' ? `${word} ${refId} (${info.datasource})` : `${word} ${refId}`;
}

function exprSentence(info: QueryInfo | undefined): string {
  return info?.expression ? ` Expression: ${ensurePeriod(info.expression)}` : '';
}

function examplesText(values: readonly string[], max = 3): string {
  if (!values.length) {
    return '';
  }
  const shown = values.slice(0, max);
  const more = values.length - shown.length;
  return more > 0 ? ` (for example ${shown.join(', ')}, and ${more} more)` : ` (for example ${shown.join(', ')})`;
}

function formatLabels(labels: Record<string, string>): string {
  const entries = Object.entries(labels);
  if (!entries.length) {
    return '{}';
  }
  return entries.map(([k, v]) => `${k}="${v}"`).join(', ');
}

function noDataCellsPhrase(n: number): string {
  return `${counted(n, 'cell')} ${have(n)} no data`;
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

/** Formats one grouped used-query failure (`query-failure:*` or `query-failure:request-wide`). */
function formatQueryFailure(f: QueryFailure, cells: readonly string[]): ProblemItem {
  const k = f.queries.length;
  const firstRef = f.queries[0]?.refId ?? '';
  const tail = cells.length > 0 ? `: ${noDataCellsPhrase(cells.length)}` : '';
  const queriesLine = failureQueryList(f.queries);
  const errorText = ensurePeriod(f.details);
  const errorLine = errorText ? `Error: ${errorText}` : undefined;
  const key = failureKey(f);

  if (f.datasourceKind === 'request-wide') {
    return {
      key,
      summary: `The panel request failed${tail}`,
      details: [
        'The request of the panel failed with one error that names no query.',
        queriesLine,
        ...(errorLine ? [errorLine] : []),
        'Run each query in Explore to find the one that fails.',
      ].join('\n'),
      severity: 'error',
      group: 'data',
      scope: 'panel',
      cells,
    };
  }

  const subject = failureSubject(f);
  let summary: string;
  let cause: string;
  let action: string;

  switch (f.causeKind) {
    case 'syntax':
      summary = `${subject.upper} rejects ${k === 1 ? `query ${firstRef}` : `${k} queries`}${tail}`;
      cause = `${subject.upper} did not accept the text of the query.`;
      action = 'Correct the query text in panel edit.';
      break;
    case 'expensive':
      summary = `${subject.upper} stops ${k === 1 ? `query ${firstRef}` : `${k} queries`}${tail}`;
      cause = `${subject.upper} stopped the query at its time limit or sample limit.`;
      action = 'Select a shorter time range.';
      break;
    case 'dns':
      summary = `${subject.upper} is not reachable${tail}`;
      cause = `Grafana cannot find the host of ${subject.lower}.`;
      action = 'Make sure that the URL in the datasource settings is correct.';
      break;
    case 'refused':
      summary = `${subject.upper} is not reachable${tail}`;
      cause = `${subject.upper} refused the connection.`;
      action = 'Make sure that the datasource server is in operation.';
      break;
    case 'no-route':
      summary = `${subject.upper} is not reachable${tail}`;
      cause = `Grafana has no network route to ${subject.lower}.`;
      action = 'Examine the network between Grafana and the datasource server.';
      break;
    case 'timeout':
      summary = `${subject.upper} does not answer${tail}`;
      cause = `${subject.upper} did not answer in time.`;
      action = 'Make sure that the datasource server is in operation.';
      break;
    case 'not-found': {
      const saved = f.datasourceKind !== 'panel' && f.datasource ? ` (saved datasource: ${f.datasource})` : '';
      summary = `Datasource of ${k === 1 ? `query ${firstRef}` : `${k} queries`} not found${tail}`;
      cause = `Grafana has no datasource or plugin for the query${saved}.`;
      action = `Select an available datasource for ${k === 1 ? `query ${firstRef}` : 'these queries'} in panel edit.`;
      break;
    }
    case 'unauthorized':
      summary = `${subject.upper} refuses access (401)${tail}`;
      cause = `${subject.upper} did not accept the credentials of Grafana.`;
      action = 'Correct the credentials in the datasource settings.';
      break;
    case 'forbidden':
      summary = `${subject.upper} refuses access (403)${tail}`;
      cause = `The account that Grafana uses has no permission on ${subject.lower}.`;
      action = 'Give the account permission to read.';
      break;
    case 'server-error':
      summary = `${subject.upper} server error${f.status !== undefined ? ` (${f.status})` : ''}${tail}`;
      cause = `${subject.upper} returned a server error.`;
      action = 'Examine the datasource server logs.';
      break;
    case 'other':
      summary = `${subject.upper} cannot run ${k === 1 ? `query ${firstRef}` : 'queries'}${tail}`;
      cause = `${subject.upper} returned an error.`;
      action = 'Run the query in Explore to see the full error.';
      break;
  }

  return {
    key,
    summary,
    details: [cause, queriesLine, ...(errorLine ? [errorLine] : []), action].join('\n'),
    severity: 'error',
    group: 'data',
    scope: 'panel',
    cells,
  };
}

/** Formats one unused failed query (`query-failure:unused`, setup, warning). */
function formatUnusedFailure(refId: string, message: string, info: QueryInfo): ProblemItem {
  const q = queryRef(refId, info);
  const summary =
    info.datasourceKind === 'name'
      ? `Query ${refId} (${info.datasource}) fails and no cell uses it`
      : `Query ${refId} fails and no cell uses it`;
  const errorText = ensurePeriod(message);
  const errorSentence = errorText ? ` Error: ${errorText}` : '';
  const details = `No cell in the diagram uses ${q}, and the query returned an error.${exprSentence(info)}${errorSentence} Remove query ${refId} from the panel if the diagram does not need it.`;
  return {
    key: JSON.stringify(['failure-unused', refId]),
    summary,
    details,
    severity: 'warning',
    group: 'setup',
    scope: 'panel',
    cells: [],
  };
}

/** Severity and group for cell status kinds that appear in the problem list. */
const STATUS_META: Partial<Record<StatusProblemKind, { severity: ProblemSeverity; group: ProblemGroup }>> = {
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

interface StatusGroupAcc {
  kind: StatusProblemKind;
  severity: ProblemSeverity;
  group: ProblemGroup;
  refId: string;
  cells: string[];
  examples: string[];
  seenExamples: Set<string>;
  oldestSampleAt?: number;
  freshnessMs?: number;
  relativeRange?: boolean;
  lagMs?: number;
}

/** Builds grouped cell-status problems (Q7) and returns the cell ids covered by `status:no-data-*`. */
function buildStatusProblems(
  input: Pick<BuildProblemsInput, 'patches' | 'index' | 'queryInfo' | 'editing' | 'showData' | 'data'>
): { items: Array<{ item: ProblemItem; subrank: number }>; noDataStatusCells: Set<string> } {
  const { patches, index, queryInfo, editing, showData, data } = input;
  const groups = new Map<string, StatusGroupAcc>();
  const noDataStatusCells = new Set<string>();

  for (const { cellId, statusView: status } of patches.values()) {
    if (!status || status.severity === 'normal') {
      continue;
    }
    const kind = status.statusKind;
    if (!kind) {
      continue;
    }
    const meta = STATUS_META[kind];
    if (!meta) {
      continue;
    }
    if (meta.group === 'data' && !showData) {
      continue;
    }
    if (meta.group === 'setup' && !editing) {
      continue;
    }
    const key = JSON.stringify(['status', meta.severity, kind, status.refId]);
    let acc = groups.get(key);
    if (!acc) {
      acc = {
        kind,
        severity: meta.severity,
        group: meta.group,
        refId: status.refId,
        cells: [],
        examples: [],
        seenExamples: new Set(),
      };
      groups.set(key, acc);
    }
    if (index.has(cellId)) {
      acc.cells.push(cellId);
    }
    if (kind === 'no-data-down' || kind === 'no-data-nodata') {
      noDataStatusCells.add(cellId);
    }
    if ((kind === 'critical' || kind === 'warning') && status.text && status.text !== '–') {
      if (!acc.seenExamples.has(status.text)) {
        acc.seenExamples.add(status.text);
        acc.examples.push(status.text);
      }
    } else if (kind === 'partial-no-value' && status.partial) {
      const example = `${status.partial.empty} of ${status.partial.total} empty`;
      if (!acc.seenExamples.has(example)) {
        acc.seenExamples.add(example);
        acc.examples.push(example);
      }
    } else if (kind === 'stale' && status.sampleAt !== undefined && status.freshnessMs !== undefined) {
      if (acc.oldestSampleAt === undefined || status.sampleAt < acc.oldestSampleAt) {
        acc.oldestSampleAt = status.sampleAt;
        acc.freshnessMs = status.freshnessMs;
        acc.relativeRange = status.relativeRange ?? true;
        acc.lagMs = status.lagMs;
      }
    }
  }

  const rangeTo = data.timeRange?.to?.valueOf() ?? Date.now();
  const items: Array<{ item: ProblemItem; subrank: number }> = [];

  for (const [key, acc] of groups) {
    const n = acc.cells.length;
    if (n === 0) {
      continue;
    }
    const info = queryInfo(acc.refId);
    const q = queryRef(acc.refId, info);
    const Q = queryRef(acc.refId, info, true);
    const expr = exprSentence(info);
    let summary = '';
    let details = '';
    let detailParts: ProblemDetailPart[] | undefined;
    let stale: StaleAgeInfo | undefined;
    let staleExpression: string | undefined;

    switch (acc.kind) {
      case 'down':
        summary = `${counted(n, 'cell')} ${isAre(n)} down: ${q}`;
        details = `The value of ${q} for these cells is "Down".${expr} Examine the devices or links that the diagram shows as down.`;
        break;
      case 'critical':
        summary = `${counted(n, 'cell')} ${isAre(n)} critical: ${q}`;
        details = `The values are in the red range of the panel thresholds${examplesText(acc.examples)}.${expr} Examine the devices or links that the diagram shows in red.`;
        break;
      case 'warning':
        summary = `${counted(n, 'cell')} ${isAre(n)} at the warning level: ${q}`;
        details = `The values are in the orange or yellow range of the panel thresholds${examplesText(acc.examples)}.${expr} Examine the devices or links that the diagram shows in orange or yellow.`;
        break;
      case 'stale':
        summary = `${counted(n, 'cell')} ${n === 1 ? 'shows' : 'show'} old data: ${q}`;
        if (acc.oldestSampleAt !== undefined && acc.freshnessMs !== undefined) {
          stale = {
            sampleAt: acc.oldestSampleAt,
            freshnessMs: acc.freshnessMs,
            relativeRange: acc.relativeRange ?? true,
            rangeTo,
            ...(acc.lagMs ? { lagMs: acc.lagMs } : {}),
          };
          staleExpression = info.expression;
        }
        details = `The last value is older than the freshness limit.${expr} Make sure that the datasource still receives new data for these cells.`;
        break;
      case 'no-data-down': {
        summary = `${counted(n, 'cell')} ${isAre(n)} down (no data): ${q}`;
        const lead = `${Q} returned no data for these cells. This panel shows a cell with no data as down.${expr} Examine the devices that the diagram shows as down.`;
        if (editing) {
          detailParts = [lit(lead), prose(' Compare the labels in `match` with the attributes of these cells.')];
          details = partsToText(detailParts);
        } else {
          details = lead;
        }
        break;
      }
      case 'no-data-nodata': {
        summary = `${counted(n, 'cell')} ${have(n)} no data: ${q}`;
        const lead = `${Q} returned no data for these cells in the time range.${expr} Select a longer time range.`;
        if (editing) {
          detailParts = [lit(lead), prose(' Compare the labels in `match` with the attributes of these cells.')];
          details = partsToText(detailParts);
        } else {
          details = lead;
        }
        break;
      }
      case 'no-value':
        summary = `${counted(n, 'cell')} ${have(n)} no value: ${q}`;
        details = `${Q} returned data for these cells, but each value is empty.${expr} Select a longer time range.`;
        break;
      case 'partial-no-value':
        summary = `${counted(n, 'cell')} ${have(n)} incomplete data: ${q}`;
        details = `Some values of ${q} for these cells are empty, so the panel shows no status for them${examplesText(acc.examples)}.${expr} Select a longer time range.`;
        break;
      case 'missing-timestamp':
        summary = `${counted(n, 'cell')}: the data has no time: ${q}`;
        details = `The last value of ${q} has no valid time, so the panel cannot find the age of the data.${expr} Change the query to return a time field.`;
        break;
      default:
        continue;
    }

    items.push({
      item: {
        key,
        summary,
        details,
        ...(detailParts ? { detailParts } : {}),
        severity: acc.severity,
        group: acc.group,
        scope: 'cell',
        cells: acc.cells,
        ...(stale ? { stale } : {}),
        ...(staleExpression ? { staleExpression } : {}),
      },
      subrank: STATUS_SUBRANK[acc.kind] ?? 99,
    });
  }

  return { items, noDataStatusCells };
}

/** Finds the missing parent name in the inheritance chain of `cls`, or undefined when unavailable. */
function unknownParentOf(cls: string, config: ConfigV4 | null): string | undefined {
  if (!config?.classes) {
    return undefined;
  }
  const seen = new Set<string>([cls]);
  let cur: string | undefined = config.classes[cls]?.extends;
  while (cur !== undefined) {
    if (seen.has(cur)) {
      return undefined;
    }
    seen.add(cur);
    if (!Object.hasOwn(config.classes, cur)) {
      return cur;
    }
    cur = config.classes[cur]?.extends;
  }
  return undefined;
}

/** Finds the first bound `Use` matching `usePath` among `cellIds`. */
function findUse(
  usePath: string,
  cellIds: readonly string[],
  uses: ReadonlyMap<string, readonly Use[]>
): Use | undefined {
  for (const id of cellIds) {
    const found = uses.get(id)?.find((u) => u.path === usePath);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** True when a `no-series` entry refers to a `status` use. */
function isStatusUse(
  entry: Extract<ReportEntry, { kind: 'no-series' }>,
  uses: ReadonlyMap<string, readonly Use[]>
): boolean {
  const found = findUse(entry.use, entry.cellIds, uses);
  return found ? found.kind === 'status' : parsePath(entry.use).at(-1) === 'status';
}

/** True when the use of a `many-series` entry accepts `reduce` (`text`, `value`, `updown`), not link-only uses. */
function supportsReduce(
  entry: Extract<ReportEntry, { kind: 'many-series' }>,
  uses: ReadonlyMap<string, readonly Use[]>
): boolean {
  const found = findUse(
    entry.use,
    entry.cells.map((c) => c.id),
    uses
  );
  if (found) {
    return found.kind !== 'up' && found.kind !== 'down' && found.kind !== 'capacity';
  }
  const field = parsePath(entry.use)[2];
  return field !== 'up' && field !== 'down' && field !== 'capacity';
}

/** Formats one grouped setup `ReportEntry` into a `ProblemItem` (or undefined for excluded kinds). */
function formatReportGroup(
  group: ReportGroup,
  cells: readonly string[],
  config: ConfigV4 | null,
  uses: ReadonlyMap<string, readonly Use[]>,
  queryInfo: (refId: string) => QueryInfo
): ProblemItem | undefined {
  const entry = group.entries[0];
  const { key, ids } = groupIdentity(group);
  const cls = group.cls;
  const useLabel = group.uses.map((u) => u.label).join(', ');
  const paths = group.uses.length > 1 ? group.uses.map((u) => `\`${u.target.path}\``).join(', ') : undefined;
  const shortPath = group.uses[0]?.label ?? ('path' in entry ? reportUse(entry.path, cls, config) : undefined);
  const resolvedUseLabel = useLabel || ('use' in entry ? reportUse(entry.use, entry.cls, config) : undefined);
  const summary = reportEntrySummary(entry, {
    cls,
    shortPath,
    useLabel: resolvedUseLabel,
    queryLabel: (refId) => queryRef(refId, queryInfo(refId)),
    queryTitle: (refId) => queryRef(refId, queryInfo(refId), true),
  });

  const make = (
    content: string | readonly ProblemDetailPart[],
    severity: ProblemSeverity,
    scope: ProblemScope
  ): ProblemItem => {
    const detailParts = typeof content === 'string' ? [prose(content)] : content.filter((p) => p.text.length > 0);
    return {
      key,
      ids,
      summary,
      details: partsToText(detailParts),
      detailParts,
      severity,
      group: 'setup',
      scope,
      cells,
    };
  };

  switch (entry.kind) {
    case 'yaml':
    case 'orphan-series':
    case 'unmeasured-link':
    case 'query-unavailable':
      return undefined;

    case 'schema':
      return make(
        [lit(ensurePeriod(entry.message)), prose(' Correct '), code(entry.path), prose(' in the Bindings option.')],
        'error',
        'panel'
      );

    case 'outdated-config': {
      const versionText =
        typeof entry.version === 'number' || typeof entry.version === 'string'
          ? `has version ${entry.version}`
          : 'has no valid version';
      return make(
        `The config ${versionText}. This panel reads only version 4, and the plugin does not convert an old config. Write the classes again in the version 4 form (see the guide, "Old configs").`,
        'error',
        'panel'
      );
    }

    case 'class-cycle':
      return make(
        `The inheritance chain at \`classes.${entry.cls}.extends\` loops back to "${entry.cls}". Change \`classes.${entry.cls}.extends\` to break the loop.`,
        'error',
        'panel'
      );

    case 'class-unknown-parent': {
      const parent = unknownParentOf(entry.cls, config);
      const cause = parent
        ? `\`classes.${entry.cls}.extends\` names "${parent}", and the config has no class with this name.`
        : `\`classes.${entry.cls}.extends\` names a class that is not in \`classes\`.`;
      return make(`${cause} Correct the name in \`classes.${entry.cls}.extends\`.`, 'error', 'panel');
    }

    case 'class-invalid-parent':
      return make(
        `The parent class named by \`classes.${entry.cls}.extends\` has a config error, so "${entry.cls}" cannot bind. Correct the errors in the parent class first.`,
        'error',
        'panel'
      );

    case 'class-no-cells':
      return make(
        `No cell in the diagram has the attribute \`bind\` with the value "${entry.cls}" or with a class that extends "${entry.cls}". Set \`bind\` to "${entry.cls}" on the cells in draw.io.`,
        'warning',
        'panel'
      );

    case 'class-no-match': {
      const count = entry.cellIds.length;
      return make(
        `${counted(count, 'cell')} ${count === 1 ? 'binds' : 'bind'} "${entry.cls}", and \`classes.${entry.cls}.match\` is absent and not inherited. Add a \`match\` block under \`classes.${entry.cls}.match\`.`,
        'error',
        'cell'
      );
    }

    case 'unknown-class':
      return make(
        `These cells have the attribute \`bind\` with the value "${entry.bind}", and the config has no such class. Add \`classes.${entry.bind}\` to the config.`,
        'error',
        'cell'
      );

    case 'unknown-override':
      return make(
        `The config has \`overrides.${entry.cellId}\`, and the diagram has no cell with the id "${entry.cellId}". Remove \`overrides.${entry.cellId}\` from the config.`,
        'warning',
        'panel'
      );

    case 'unknown-ref': {
      const pathText = paths ?? `\`${entry.path}\``;
      return make(
        `${pathText} names query ${entry.refId}. The panel has no query with this name. Change ${pathText} to the name of a panel query.`,
        'error',
        'panel'
      );
    }

    case 'missing-attr': {
      const pathText = paths ?? `\`${entry.path}\``;
      const action = entry.attr.startsWith('__')
        ? `To use a Grafana global variable, write $${entry.attr} instead of \${${entry.attr}} at ${pathText}.`
        : `Add "${entry.attr}" to these cells in draw.io.`;
      return make(
        `${pathText} reads the cell attribute "${entry.attr}", and these cells do not have it. ${action}`,
        'error',
        'cell'
      );
    }

    case 'matcher-error': {
      const pathText = paths ?? `\`${entry.path}\``;
      return make(
        [
          prose('The regex '),
          code(entry.text),
          prose(` at ${pathText} is not valid: `),
          lit(ensurePeriod(entry.message)),
          prose(' Write the regex in PromQL (RE2) syntax.'),
        ],
        'error',
        'cell'
      );
    }

    case 'template-unresolved': {
      const pathText = paths ?? `\`${entry.path}\``;
      return make(
        `${pathText} uses \`\${value}\` or \`\${labels.…}\`. These need one series of the \`status\` query for each cell. Change \`classes.${entry.cls}.match\` so that each cell gets one series.`,
        'warning',
        'cell'
      );
    }

    case 'end-ambiguous':
      return make(
        `The two ends of these links can give the data, and the panel uses the source end. The queries have no data for the source end. If the target end has the counters, set \`at=target\` on the links (select "Use the target end" in "Edit bindings").`,
        'warning',
        'cell'
      );

    case 'no-series': {
      const refId = entry.refId ?? findUse(entry.use, entry.cellIds, uses)?.refId;
      const info = refId ? queryInfo(refId) : undefined;
      const ofQuery = refId && info ? ` of ${queryRef(refId, info)}` : '';
      const pathText = paths ?? `\`${entry.use}\``;
      return make(
        [
          prose(`${pathText} selects no series`),
          lit(`${ofQuery} for these cells.${exprSentence(info)}`),
          prose(` Compare the labels in the \`match\` of ${pathText} with the attributes of the cells.`),
        ],
        'warning',
        'cell'
      );
    }

    case 'many-series': {
      const refId =
        entry.refId ??
        findUse(
          entry.use,
          entry.cells.map((c) => c.id),
          uses
        )?.refId;
      const info = refId ? queryInfo(refId) : undefined;
      const shown = entry.cells.slice(0, 3).map((c) => `${c.id}: ${c.count}`);
      const more = entry.cells.length - shown.length;
      const cellCounts = more > 0 ? `${shown.join(', ')}, and ${more} more` : shown.join(', ');
      const pathText = paths ?? `\`${entry.use}\``;
      const action = supportsReduce(entry, uses)
        ? `Add \`reduce\` (\`sum\`, \`max\`, or \`mean\`) to ${pathText}.`
        : `Add a label to the \`match\` so that each link gets one series.`;
      return make(
        [
          prose(`${pathText} needs one series for each cell, and it selects more (`),
          lit(`${cellCounts}).${exprSentence(info)}`),
          prose(` ${action}`),
        ],
        'warning',
        'cell'
      );
    }

    case 'many-fields': {
      const info = queryInfo(entry.refId);
      return make(
        [
          lit(
            `The panel reads only the first number column of each result.${exprSentence(info)} Change the query to return one number column.`
          ),
        ],
        'warning',
        'panel'
      );
    }

    case 'invalid-series': {
      const info = queryInfo(entry.refId);
      return make(
        [lit(`${ensurePeriod(entry.message)}${exprSentence(info)} Change the query to the time series format.`)],
        'error',
        'panel'
      );
    }

    case 'duplicate-series': {
      const info = queryInfo(entry.refId);
      return make(
        [
          lit(
            `Two results have the same labels (${formatLabels(entry.labels)}) and different values at the same time.${exprSentence(info)} Keep a label in the query that makes the series different.`
          ),
        ],
        'warning',
        'panel'
      );
    }

    case 'unit-mismatch': {
      const pathText = paths ?? `\`${entry.use}\``;
      return make(
        `The series for ${pathText} have the units ${entry.units.join(', ')}. The panel can combine only bit rates and byte rates. Set the same unit for these queries in the Grafana field options.`,
        'warning',
        'cell'
      );
    }

    case 'capacity-fallback': {
      const info = entry.refId ? queryInfo(entry.refId) : undefined;
      const querySentence = entry.refId && info ? ` Query: ${queryRef(entry.refId, info)}.` : '';
      const expr = exprSentence(info);
      const middle = lit(`${querySentence}${expr}`);
      let parts: ProblemDetailPart[];
      switch (entry.reason) {
        case 'no series':
          parts = [
            prose(
              'The speed query has no data for these links now. The panel uses `cap`, or shows the rate with no percent.'
            ),
            middle,
            prose(' No action if the links are down.'),
          ];
          break;
        case 'many series':
          parts = [
            prose(
              'The speed query selects more than one series for a link. The panel uses `cap`, or shows the rate with no percent.'
            ),
            middle,
            prose(` Add a label to \`classes.${entry.cls}.match\` so that each link gets one series.`),
          ];
          break;
        case 'not finite':
        case 'not positive':
          parts = [
            prose(
              'The speed query has no speed above 0 for these links now. The panel uses `cap`, or shows the rate with no percent.'
            ),
            middle,
            prose(' No action if the links are down.'),
          ];
          break;
        case 'not a rate':
          parts = [
            prose(
              'The unit of the speed query is not a data rate. The panel uses `cap`, or shows the rate with no percent.'
            ),
            middle,
            prose(' Set the field unit of the speed query to bit/s.'),
          ];
          break;
        default:
          parts = [
            prose('The speed query has no value for these links now ('),
            lit(entry.reason),
            prose('). The panel uses `cap`, or shows the rate with no percent.'),
            middle,
          ];
          break;
      }
      return make(parts, 'warning', 'cell');
    }

    case 'bad-cap':
      return make(
        [
          prose('The panel cannot read '),
          code(`${entry.attr}="${entry.value}"`),
          prose(' as a speed. Write a number with `k`, `M`, `G`, or `T` (for example `1G` or `50M/10M`) in draw.io.'),
        ],
        'warning',
        'cell'
      );

    case 'cap-conflict':
      return make(
        [
          prose('The attributes '),
          code(`cap="${entry.cap}"`),
          prose(' and '),
          code(`capacity="${entry.capacity}"`),
          prose(' are different. The panel uses `cap`. Remove the attribute `capacity` in draw.io.'),
        ],
        'warning',
        'cell'
      );

    case 'no-edge-ends': {
      const parts =
        entry.reason === 'compressed page'
          ? [
              prose(
                'An old plugin version stored the diagram in a compressed form. Open the diagram in the draw.io editor and save it one time.'
              ),
            ]
          : entry.reason === 'the diagram XML does not parse'
            ? [prose('The stored diagram has damage. Import the `.drawio` file again.')]
            : [lit(ensurePeriod(entry.reason))];
      return make(parts, 'error', 'cell');
    }

    case 'unused-field':
      return make(
        `\`classes.${entry.cls}.${entry.field}\` applies only to links, and these cells are not links. Move \`${entry.field}\` to a class that only links use.`,
        'warning',
        'cell'
      );
  }
}

/**
 * Builds the ordered list of problems for the problem icon and problem list.
 *
 * - Data problems show to every viewer when `showData` is true.
 * - Setup problems show only in panel edit (`editing` is true), even when `showData` is false.
 * - Loading states, `orphan-series`, `unmeasured-link`, `yaml` and `svg-foreign-object` are excluded.
 * - Order: panel problems first, then cell problems; worst severity first; then most affected cells first.
 */
export function buildProblems(input: BuildProblemsInput): ProblemItem[] {
  const { patches, bound, config, index, data, queryInfo, legacyRules, editing, showData } = input;
  const collected: Array<{ item: ProblemItem; subrank: number; seq: number }> = [];
  let seq = 0;
  const push = (item: ProblemItem, subrank = 50) => {
    collected.push({ item, subrank, seq: seq++ });
  };

  // 1. Legacy v1 rules (setup, warning, panel)
  if (editing && legacyRules > 0) {
    const legacyDetails =
      'The dashboard still has rules that an old version of the plugin saved. This panel does not read them. Remove `rules` from the panel options JSON after you write the bindings in version 4.';
    push({
      key: JSON.stringify(['panel', 'legacy-rules']),
      summary: `The panel ignores ${counted(legacyRules, 'rule')} of version 1`,
      details: legacyDetails,
      detailParts: [prose(legacyDetails)],
      severity: 'warning',
      group: 'setup',
      scope: 'panel',
      cells: [],
    });
  }

  // 2. Failed queries: split used (data, error) and unused (setup, warning)
  const failed = failedQueries(bound.report, data);
  const usedFailed = failed.filter((f) => !f.unused);
  const unusedFailed = failed.filter((f) => f.unused);
  const usedFailures = groupQueryFailures(usedFailed, queryInfo);
  const hasRequestWide = usedFailures.some((f) => f.requestWide);

  if (showData) {
    for (const f of usedFailures) {
      const cells = inIndex(failureCells(f, bound.uses), index);
      push(formatQueryFailure(f, cells));
    }
  }
  if (editing && !hasRequestWide) {
    for (const f of unusedFailed) {
      push(formatUnusedFailure(f.refId, f.message, queryInfo(f.refId)));
    }
  }

  // 3. Cell-status problems (data + status:missing-timestamp setup)
  const { items: statusItems, noDataStatusCells } = buildStatusProblems({
    patches,
    index,
    queryInfo,
    editing,
    showData,
    data,
  });
  for (const s of statusItems) {
    push(s.item, s.subrank);
  }

  // 4. Setup report entries (panel edit only)
  if (editing) {
    const raw = otherEntries(bound.report, failed).filter(
      (entry) =>
        entry.kind !== 'unmeasured-link' &&
        entry.kind !== 'orphan-series' &&
        entry.kind !== 'yaml' &&
        !(entry.kind === 'query-unavailable' && entry.state === 'loading')
    );

    // Q3: hide `no-series` for `status` on cells that already show `status:no-data-*`.
    const filtered: ReportEntry[] = [];
    for (const entry of raw) {
      if (entry.kind === 'no-series' && noDataStatusCells.size > 0 && isStatusUse(entry, bound.uses)) {
        const remaining = entry.cellIds.filter((id) => !noDataStatusCells.has(id));
        if (remaining.length > 0) {
          filtered.push({ ...entry, cellIds: remaining });
        }
        continue;
      }
      filtered.push(entry);
    }

    // Keep distinct `no-series`, `many-series`, and `capacity-fallback` uses separate when their query differs.
    const groups = groupReport(filtered, config);
    for (const group of groups) {
      const cells = inIndex(groupCells(group, bound.uses), index);
      const item = formatReportGroup(group, cells, config, bound.uses, queryInfo);
      if (item) {
        push(item);
      }
    }
  }

  // Order: panel problems first, then cell problems, worst severity first, then most cells, then status subrank/seq.
  collected.sort(
    (a, b) =>
      SCOPE_RANK[a.item.scope] - SCOPE_RANK[b.item.scope] ||
      SEVERITY_RANK[a.item.severity] - SEVERITY_RANK[b.item.severity] ||
      b.item.cells.length - a.item.cells.length ||
      a.subrank - b.subrank ||
      a.seq - b.seq
  );

  return collected.map((c) => c.item);
}
