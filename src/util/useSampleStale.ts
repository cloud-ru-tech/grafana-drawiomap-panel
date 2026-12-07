import { useEffect, useMemo, useState } from 'react';

/** The largest delay a timer takes; a longer wait wakes up and sets the timer again. */
const MAX_TIMER_MS = 2147483647;

/** The one test of a deadline against the clock: a sample is stale after `sampleAt + staleAfterMs`, not at it. */
export const isPast = (deadline: number, now: number): boolean => now > deadline;

/**
 * The clock, read again after each deadline passes. `isPast(deadline, now)` is the test every caller makes. One
 * timer at most. The effect compares the stored read with the real clock: a deadline between the two (it passed before anyone read the clock, or the clock went backwards) is
 * corrected in a microtask, with no timer, so the correction renders before the next animation frame. Each read is
 * a new object, so a read that gives the same millisecond still runs the effect and arms the next timer.
 */
export function useClock(deadlines: readonly number[]): number {
  const [clock, setClock] = useState(() => ({ now: Date.now() }));
  const key = useMemo(() => deadlines.join('|'), [deadlines]);
  useEffect(() => {
    if (!key) {
      return;
    }
    const real = Date.now();
    const stored = clock.now;
    const lo = Math.min(stored, real);
    const hi = Math.max(stored, real);
    let next = Infinity;
    let unseen = false;
    for (const at of key.split('|').map(Number)) {
      if (at >= lo && at < hi) {
        unseen = true;
      }
      if (at >= real && at < next) {
        next = at;
      }
    }
    if (unseen) {
      let active = true;
      queueMicrotask(() => {
        if (active) {
          setClock({ now: Date.now() });
        }
      });
      return () => {
        active = false;
      };
    }
    if (!Number.isFinite(next)) {
      return;
    }
    const timer = setTimeout(() => setClock({ now: Date.now() }), Math.min(MAX_TIMER_MS, next - real + 1));
    return () => clearTimeout(timer);
  }, [key, clock]);
  return clock.now;
}
