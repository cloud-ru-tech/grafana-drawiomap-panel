import type { Use } from '../binding/uses';
import type { CellIndex } from '../types';
import type { QueryFailure } from './queryFailures';
import { entryTarget, type ReportGroup } from './reportView';

/**
 * One warning of the badge: its text (the first line is the short line, the lines after it are the details) and the
 * cells of the diagram that it is about. A panel-level warning (the config, the YAML, the series, the SVG) has no
 * cells: its row in the warning list lights nothing on the map.
 */
export interface WarningItem {
  /**
   * The identity of the warning across a refresh: not its text, which has counts. The list keeps the row (its focus
   * and its light) while the key stays.
   */
  key: string;
  /** Other identities of the same warning (a report group that merged): a row that lost its key finds it by them. */
  ids?: readonly string[];
  text: string;
  cells: readonly string[];
}

/** A warning about the whole panel: no cells. The key is the text, or `key` when the text has a count. */
export const panelWarning = (text: string, key = text): WarningItem => ({
  key: JSON.stringify(['panel', key]),
  text,
  cells: [],
});

/** The key of a failed query group: its datasource and its cause (not the count of its queries). */
export const failureKey = (failure: QueryFailure): string =>
  JSON.stringify(['failure', failure.datasourceKind, failure.datasource, failure.causeKind, failure.status ?? null]);

/** The cells that bind a query of `refIds` (any use: status, text, rows, charts, link halves, capacity). */
export function cellsOfRefIds(uses: ReadonlyMap<string, readonly Use[]>, refIds: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const [cellId, list] of uses) {
    if (list.some((use) => refIds.has(use.refId))) {
      out.push(cellId);
    }
  }
  return out;
}

/**
 * The cells of a group of report entries: the cells of each entry, and for an unknown query (`unknown-ref`, which
 * has no cells of its own) the cells that bind that refId.
 */
export function groupCells(group: ReportGroup, uses: ReadonlyMap<string, readonly Use[]>): string[] {
  const refIds = new Set<string>();
  const out = new Set<string>();
  for (const entry of group.entries) {
    if (entry.kind === 'unknown-ref') {
      refIds.add(entry.refId);
    }
    for (const id of entryTarget(entry).cells) {
      out.add(id);
    }
  }
  if (refIds.size) {
    for (const id of cellsOfRefIds(uses, refIds)) {
      out.add(id);
    }
  }
  return [...out];
}

/** The cells of a failed query group: the cells that bind one of its queries. */
export function failureCells(failure: QueryFailure, uses: ReadonlyMap<string, readonly Use[]>): string[] {
  return cellsOfRefIds(uses, new Set(failure.queries.map((q) => q.refId)));
}

/** The ids that the diagram index has, each one time: a cell that is not in the diagram cannot light. */
export function inIndex(ids: Iterable<string>, index: CellIndex): string[] {
  return [...new Set(ids)].filter((id) => index.has(id));
}
