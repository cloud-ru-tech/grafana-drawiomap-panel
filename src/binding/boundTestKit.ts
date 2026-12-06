import type { BindResult } from './bind';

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
  const ids = [...new Set([...result.patches.keys(), ...result.uses.keys()])];
  return plain({
    patchOrder: [...result.patches.keys()],
    byClass: [...result.cells],
    deadlines: result.deadlines,
    cells: Object.fromEntries(
      ids.map((id) => [
        id,
        {
          patch: result.patches.get(id),
          uses: (result.uses.get(id) ?? []).map((use) => ({
            kind: use.kind,
            path: use.path,
            refId: use.refId,
            end: use.end,
            series: labelsOf(result.series.get(id)?.get(use.path) ?? []),
            resolved: result.resolved.get(id)?.get(use.path),
          })),
          matchOrigin: result.matchOrigins.get(id),
          measured: result.measured.get(id),
          capacity: result.capacity.get(id),
          inherited: [...(result.inherited.get(id) ?? [])],
        },
      ])
    ),
  });
}
