import { CAPACITY_QUERY_FAILED } from '../binding/capacity';
import type { ReportEntry } from '../binding/report';
import { parsePath } from '../model/yamlPath';
import { CATALOGUE } from './catalogue';
import { collectDataProblems, statusGroups, statusProblem, type DataProblems } from './dataProblems';
import { inIndex, type CellUses } from './problemCells';
import type { FailedQuery, QueryInfo } from './queryFailures';
import { describeGroup, groupCells, groupIdentity, groupReport } from './reportView';
import {
  counted,
  DEFAULT_SUBRANK,
  ensurePeriod,
  exprSentence,
  partsToText,
  queryRef,
  sortProblems,
  type BuildProblemsInput,
  type ProblemItem,
  type RankedProblem,
} from './types';

/** Formats one unused failed query (`query-failure:unused`, setup, warning). */
function formatUnusedFailure(refId: string, message: string, info: QueryInfo): ProblemItem {
  const errorText = ensurePeriod(message);
  const errorSentence = errorText ? ` Error: ${errorText}` : '';
  return {
    key: JSON.stringify(['failure-unused', refId]),
    summary: `${queryRef(refId, info, true)} fails and no cell uses it`,
    details: `No cell in the diagram uses ${queryRef(refId, info)}, and the query returned an error.${exprSentence(info)}${errorSentence} Remove query ${refId} from the panel if the diagram does not need it.`,
    severity: 'warning',
    group: 'setup',
    scope: 'panel',
    cells: [],
  };
}

/** True when a `no-series` entry refers to a `status` use. */
function isStatusUse(entry: Extract<ReportEntry, { kind: 'no-series' }>, cells: CellUses): boolean {
  const found = entry.cellIds.map((id) => cells.get(id)?.uses.find((u) => u.use.path === entry.use)?.use).find(Boolean);
  return found ? found.kind === 'status' : parsePath(entry.use).at(-1) === 'status';
}

/**
 * The report entries that are setup problems: the `problem` kinds of the catalogue. A failed query has its grouped
 * data problem, so a `capacity-fallback` "query failed" does not say it again. A `no-series` of a `status` use leaves
 * out the cells that show `status:no-data-*` (Q3).
 */
function setupEntries(
  report: readonly ReportEntry[],
  failed: readonly FailedQuery[],
  noDataCells: ReadonlySet<string>,
  cells: CellUses
): ReportEntry[] {
  const out: ReportEntry[] = [];
  for (const entry of report) {
    if (
      CATALOGUE[entry.kind].audience !== 'problem' ||
      (failed.length && entry.kind === 'capacity-fallback' && entry.reason === CAPACITY_QUERY_FAILED)
    ) {
      continue;
    }
    if (entry.kind === 'no-series' && noDataCells.size > 0 && isStatusUse(entry, cells)) {
      const remaining = entry.cellIds.filter((id) => !noDataCells.has(id));
      if (remaining.length > 0) {
        out.push({ ...entry, cellIds: remaining });
      }
      continue;
    }
    out.push(entry);
  }
  return out;
}

/**
 * The setup problems of panel edit, before the sort: the failed queries that no cell uses, the cells with no time
 * in their data, and the report entries of the `problem` audience, grouped as the Match report groups them.
 */
function collectSetupProblems(input: BuildProblemsInput, data: DataProblems): RankedProblem[] {
  const { bound, config, index, queryInfo } = input;
  const ranked: RankedProblem[] = [];
  if (!data.requestWide) {
    for (const f of data.failed.filter((failure) => failure.unused)) {
      ranked.push({ item: formatUnusedFailure(f.refId, f.message, queryInfo(f.refId)), subrank: DEFAULT_SUBRANK });
    }
  }
  for (const acc of statusGroups(bound.cells, index, 'setup').groups) {
    if (acc.kind === 'missing-timestamp') {
      const info = queryInfo(acc.refId);
      const q = queryRef(acc.refId, info);
      ranked.push(
        statusProblem(
          acc,
          `${counted(acc.cells.length, 'cell')}: the data has no time: ${q}`,
          `The last value of ${q} has no valid time, so the panel cannot find the age of the data.${exprSentence(info)} Change the query to return a time field.`
        )
      );
    }
  }
  const entries = setupEntries(bound.report, data.failed, data.noDataCells, bound.cells);
  for (const group of groupReport(entries, config)) {
    const spec = CATALOGUE[group.entries[0].kind];
    const { summary, details } = describeGroup(group, { config, cells: bound.cells, queryInfo });
    ranked.push({
      item: {
        ...groupIdentity(group),
        summary,
        details: partsToText(details),
        detailParts: details,
        severity: spec.severity === 'error' ? 'error' : 'warning',
        group: 'setup',
        scope: spec.scope,
        cells: inIndex(groupCells(group, bound.cells), index),
      },
      subrank: DEFAULT_SUBRANK,
    });
  }
  return ranked;
}

/**
 * Builds the ordered list of problems for the problem icon and problem list in panel edit.
 *
 * - Data problems show to every viewer when `showData` is true (`buildDataProblems`, the view chunk).
 * - Setup problems show only in panel edit, even when `showData` is false. This module is an edit-only chunk.
 * - Loading states and the kinds that only the Match report or the YAML show are excluded.
 * - Order: panel problems first, then cell problems; worst severity first; then most affected cells first.
 */
export function buildProblems(input: BuildProblemsInput): ProblemItem[] {
  const data = collectDataProblems(input);
  return sortProblems(input.editing ? [...data.ranked, ...collectSetupProblems(input, data)] : data.ranked);
}
