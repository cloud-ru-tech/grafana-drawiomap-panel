import type { GrafanaTheme2, PanelData } from '@grafana/data';
import type { BindResult } from '../binding/bind';
import { DEFAULT_STALE_COLOR } from '../binding/color';
import type { StaleAge } from '../binding/status';
import type { BindingConfig } from '../config/v4';
import type { CellIndex } from '../types';
import type { QueryInfo } from './queryFailures';

export type ProblemSeverity = 'error' | 'warning' | 'stale';
export type ProblemGroup = 'data' | 'setup';
export type ProblemScope = 'panel' | 'cell';

/** Metadata for a stale-data problem so the list computes `{age}` at render time. */
export interface StaleAgeInfo extends StaleAge {
  /** The end of the time range in ms: the age of a sample on an absolute range counts to it. */
  rangeTo: number;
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
  /** Cause and fix shown in the disclosure (for stale problems, call `formatProblemParts` at render time). */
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
  /** Expression text for `status:stale`, inserted when `formatProblemParts` builds the details. */
  staleExpression?: string;
}

export interface BuildProblemsInput {
  /** The bind result at the current clock: the status of each cell, the uses of each cell and the report. */
  bound: Pick<BindResult, 'report' | 'cells'>;
  config: BindingConfig | null;
  index: CellIndex;
  data: Pick<PanelData, 'errors' | 'error' | 'request' | 'timeRange'>;
  queryInfo: (refId: string) => QueryInfo;
  /** Panel edit shows setup problems and adds author guidance to no-data status details. */
  editing: boolean;
  /** The Show problems option (default true). Off hides data problems; panel edit still shows setup problems. */
  showData: boolean;
}

/** A problem before the sort: `subrank` orders the cell-status kinds of one severity. */
export interface RankedProblem {
  item: ProblemItem;
  subrank: number;
}

/** The subrank of a problem with no status kind: after every status kind. */
export const DEFAULT_SUBRANK = 50;

const SEVERITY_RANK: Record<ProblemSeverity, number> = { error: 0, warning: 1, stale: 2 };
const SCOPE_RANK: Record<ProblemScope, number> = { panel: 0, cell: 1 };

/**
 * The order of the problem list: panel problems first, then cell problems; worst severity first; then most cells
 * first; then the status subrank; then the order of the input.
 */
export function sortProblems(ranked: readonly RankedProblem[]): ProblemItem[] {
  return ranked
    .map((r, seq) => ({ ...r, seq }))
    .sort(
      (a, b) =>
        SCOPE_RANK[a.item.scope] - SCOPE_RANK[b.item.scope] ||
        SEVERITY_RANK[a.item.severity] - SEVERITY_RANK[b.item.severity] ||
        b.item.cells.length - a.item.cells.length ||
        a.subrank - b.subrank ||
        a.seq - b.seq
    )
    .map((r) => r.item);
}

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

export const prose = (text: string): ProblemDetailPart => ({ text, kind: 'prose' });
export const code = (text: string): ProblemDetailPart => ({ text, kind: 'code' });
export const lit = (text: string): ProblemDetailPart => ({ text, kind: 'literal' });

/** The plain text of detail parts: a `code` part gets its backticks back. */
export function partsToText(parts: readonly ProblemDetailPart[]): string {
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

/** The text with a final full stop; an empty text stays empty. */
export function ensurePeriod(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return '';
  }
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** `query A (VictoriaMetrics)` when Grafana names the datasource, else `query A`. */
export function queryRef(refId: string, info: QueryInfo, capitalize = false): string {
  const word = capitalize ? 'Query' : 'query';
  return info.datasourceKind === 'name' ? `${word} ${refId} (${info.datasource})` : `${word} ${refId}`;
}

/** ` Expression: <text>.` when the query has an expression, else an empty text. */
export function exprSentence(info: QueryInfo | undefined): string {
  return info?.expression ? ` Expression: ${ensurePeriod(info.expression)}` : '';
}

export const counted = (n: number, singular: string, plural = `${singular}s`) => `${n} ${n === 1 ? singular : plural}`;
export const have = (n: number) => (n === 1 ? 'has' : 'have');
export const isAre = (n: number) => (n === 1 ? 'is' : 'are');
