import { durationMs, type QueryRange } from '../query/timing';
import type { Series } from '../query/snapshot';
import type { PatchMap } from '../types';
import { isPast } from './status';

/**
 * The stale pass (spec 3.5): the patches at the moment `now`. A patch whose deadline is past (`staleAfter.at`) shows
 * its stale status; each other patch is the same object. The patches of the bind do not change, and with no deadline
 * past the result is the same map.
 */
export function atClock(patches: PatchMap, now: number): PatchMap {
  let shown = patches;
  for (const [id, patch] of patches) {
    if (patch.staleAfter && isPast(patch.staleAfter.at, now)) {
      if (shown === patches) {
        shown = new Map(patches);
      }
      shown.set(id, { ...patch, status: patch.staleAfter.status });
    }
  }
  return shown;
}

/** Resolve a duration or a factor of the query cadence. No cadence means no factor check. */
export function freshnessMs(policy: string, cadence: number | undefined): number | undefined {
  if (/^\d+(?:\.\d+)?x$/.test(policy)) {
    if (cadence === undefined || !Number.isFinite(cadence) || cadence <= 0) {
      return undefined;
    }
    const ms = Number(policy.slice(0, -1)) * cadence;
    return Number.isFinite(ms) ? ms : undefined;
  }
  return /^\d+(?:ms|s|m|h)$/.test(policy) ? durationMs(policy) : undefined;
}

/**
 * Check age at an absolute range end, or give the clock the first relative deadline. Capacity callers skip this check.
 * `range` is read only when a sample needs the check: an instant query, no limit or no sample never reads it.
 */
export function staleCheck(
  series: Series[],
  ctx: { range: () => QueryRange; freshnessMs?: number; instant: boolean }
): { stale: boolean; deadline?: number; reason?: string; oldest?: number; relative?: boolean; lag?: number } {
  if (ctx.instant || ctx.freshnessMs === undefined || !Number.isFinite(ctx.freshnessMs) || ctx.freshnessMs < 0) {
    return { stale: false };
  }
  let oldest = Infinity;
  for (const item of series) {
    let last = item.values.length - 1;
    while (last >= 0 && item.values[last] === null) {
      last--;
    }
    if (last < 0) {
      continue;
    }
    const time = item.times[last];
    if (!Number.isFinite(time)) {
      return { stale: false, reason: 'Sample timestamp is missing' };
    }
    oldest = Math.min(oldest, time);
  }
  if (!Number.isFinite(oldest)) {
    return { stale: false };
  }
  const { to, relative, lagMs: lag } = ctx.range();
  if (!relative) {
    return { stale: isPast(oldest + ctx.freshnessMs, to), oldest, relative: false };
  }
  return { stale: false, deadline: oldest + ctx.freshnessMs + lag, oldest, relative: true, lag };
}
