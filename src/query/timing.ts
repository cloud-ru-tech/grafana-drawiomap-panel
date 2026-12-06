import { rangeUtil, type DataQueryRequest, type TimeRange } from '@grafana/data';
import type { Series } from './snapshot';

/** The end of the time range as the stale check reads it. */
export interface QueryRange {
  to: number;
  /** the range ends at `now`: it moves with the clock */
  relative: boolean;
  /** the time from the range end to the start of the request */
  lagMs: number;
}

export function queryRange(timeRange: TimeRange, startTime?: number): QueryRange {
  const to = timeRange.to.valueOf();
  const relative = typeof timeRange.raw.to === 'string' && timeRange.raw.to.includes('now');
  return { to, relative, lagMs: Math.max(0, (startTime ?? to) - to) };
}

/** A Grafana interval text (`30s`, `1m`) in milliseconds. */
export function durationMs(value: unknown): number | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  try {
    const ms = rangeUtil.intervalToMs(value);
    return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
  } catch {
    return undefined;
  }
}

/** Use the larger request or target step. Without either step, use the median sample step. */
export function cadenceOf(refId: string, request: DataQueryRequest | undefined, series: Series[]): number | undefined {
  const target = request?.targets.find((item) => item.refId === refId);
  const targetStep = target && 'interval' in target ? durationMs(target.interval) : undefined;
  const interval = Math.max(request?.intervalMs || 0, targetStep ?? 0);
  if (Number.isFinite(interval) && interval > 0) {
    return interval;
  }
  const steps: number[] = [];
  for (const item of series) {
    if (item.refId !== refId) {
      continue;
    }
    for (let i = 1; i < item.times.length; i++) {
      const step = item.times[i] - item.times[i - 1];
      if (Number.isFinite(step) && step > 0) {
        steps.push(step);
      }
    }
  }
  if (!steps.length) {
    return undefined;
  }
  steps.sort((a, b) => a - b);
  const middle = Math.floor(steps.length / 2);
  return steps.length % 2 ? steps[middle] : (steps[middle - 1] + steps[middle]) / 2;
}
