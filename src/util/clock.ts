/** The one test of a deadline against the clock: a sample is stale after `sampleAt + staleAfterMs`, not at it. */
export const isPast = (deadline: number, now: number): boolean => now > deadline;
