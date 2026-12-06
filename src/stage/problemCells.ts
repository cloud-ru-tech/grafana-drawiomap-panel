import type { Use } from '../binding/uses';
import type { CellIndex } from '../types';
import type { QueryFailure } from './queryFailures';
import { entryTarget, type ReportGroup } from './reportView';

/** The key of a failed query group: its datasource and its cause (not the count of its queries). */
export const failureKey = (failure: QueryFailure): string =>
  JSON.stringify(['failure', failure.datasourceKind, failure.datasource, failure.causeKind, failure.status ?? null]);

/** The uses of each bound cell, as the bind gives them (`BindResult.cells`). */
export type CellUses = ReadonlyMap<string, { readonly uses: ReadonlyArray<{ readonly use: Use }> }>;

/** The cells that bind a query of `refIds` (any use: status, text, rows, charts, link halves, capacity). */
export function cellsOfRefIds(cells: CellUses, refIds: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const [cellId, cell] of cells) {
    if (cell.uses.some(({ use }) => refIds.has(use.refId))) {
      out.push(cellId);
    }
  }
  return out;
}

/**
 * The cells of a group of report entries: the cells of each entry, and for an unknown query (`unknown-ref`, which
 * has no cells of its own) the cells that bind that refId.
 */
export function groupCells(group: ReportGroup, cells: CellUses): string[] {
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
    for (const id of cellsOfRefIds(cells, refIds)) {
      out.add(id);
    }
  }
  return [...out];
}

/** The cells of a failed query group: the cells that bind one of its queries. */
export function failureCells(failure: QueryFailure, cells: CellUses): string[] {
  return cellsOfRefIds(cells, new Set(failure.queries.map((q) => q.refId)));
}

/** The ids that the diagram index has, each one time: a cell that is not in the diagram cannot light. */
export function inIndex(ids: Iterable<string>, index: CellIndex): string[] {
  return [...new Set(ids)].filter((id) => index.has(id));
}
