import type { Use } from '../binding/uses';
import type { CellIndex } from '../types';
import type { QueryFailure } from './queryFailures';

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

/** The cells of a failed query group: the cells that bind one of its queries. */
export function failureCells(failure: QueryFailure, cells: CellUses): string[] {
  return cellsOfRefIds(cells, new Set(failure.queries.map((q) => q.refId)));
}

/** The ids that the diagram index has, each one time: a cell that is not in the diagram cannot light. */
export function inIndex(ids: Iterable<string>, index: CellIndex): string[] {
  return [...new Set(ids)].filter((id) => index.has(id));
}
