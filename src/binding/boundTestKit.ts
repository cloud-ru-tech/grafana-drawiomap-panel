import type { Series } from '../query/snapshot';
import type { BindResult } from './bind';
import type { UsePath } from '../config/report';
import type { Use } from './uses';

type Cells = Pick<BindResult, 'cells'>;

/** The uses of a cell that binds; undefined for a cell with no class (it cannot bind, or it has no `bind`). */
export function usesOf(result: Cells, cellId: string): Use[] | undefined {
  const cell = result.cells.get(cellId);
  return cell?.cls ? cell.uses.map((u) => u.use) : undefined;
}

/** The uses of each cell that binds, in the order of the bind. */
export function allUses(result: Cells): Map<string, Use[]> {
  return new Map(
    [...result.cells].filter(([, cell]) => cell.cls).map(([id, cell]) => [id, cell.uses.map((u) => u.use)])
  );
}

/** The series of each use of a cell that binds, by use path. */
export function seriesByPath(result: Cells, cellId: string): Map<UsePath, Series[]> | undefined {
  const cell = result.cells.get(cellId);
  return cell?.cls ? new Map(cell.uses.map((u) => [u.use.path, u.series])) : undefined;
}

/** The series that one use of a cell selects. */
export function seriesOf(result: Cells, cellId: string, path: UsePath): Series[] | undefined {
  return seriesByPath(result, cellId)?.get(path);
}

/** The ids of the cells with a patch, in the order of the bind. */
export function patchIds(result: Cells): string[] {
  return [...result.cells].filter(([, cell]) => cell.patch).map(([id]) => id);
}

const labelsOf = (series: Array<{ refId: string; labels: Record<string, string> }>) =>
  series.map((s) => `${s.refId}${JSON.stringify(Object.entries(s.labels).sort())}`);

/** A value with no function and no field object: a snapshot of it shows only what the bind decided. */
export function plain(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, v) => (key === 'field' || key === 'frame' || typeof v === 'function' ? undefined : v))
  );
}

/**
 * The result of a bind as plain data, for a snapshot: the patches in their order, then for each cell its uses with
 * the selected series, the resolved matchers, the capacity, the measured end and the inherited names.
 */
export function boundRecord(result: BindResult): unknown {
  return plain({
    patchOrder: patchIds(result),
    byClass: [...result.byClass],
    deadlines: result.deadlines,
    cells: Object.fromEntries(
      [...result.cells].map(([id, cell]) => [
        id,
        {
          patch: cell.patch,
          uses: cell.uses.map((u) => {
            const failed = u.matchProblem ?? (u.resolved ? undefined : u.problem);
            return {
              kind: u.use.kind,
              path: u.use.path,
              refId: u.use.refId,
              end: u.use.end,
              series: labelsOf(u.series),
              resolved: failed
                ? { problem: failed.reason, ...(failed.detail ? { detail: failed.detail } : {}) }
                : { matchers: u.resolved },
            };
          }),
          matchOrigin: cell.matchOrigin,
          measured: cell.measured,
          capacity: cell.capacity,
          inherited: [...(cell.inherited ?? [])],
        },
      ])
    ),
  });
}
