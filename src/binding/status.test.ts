import { describe, expect, it } from 'vitest';
import { isPast, STATE_RANK, statusLevel, type StatusState } from './status';

describe('statusLevel', () => {
  it('groups the states into the levels that the paint, the text and the legend show', () => {
    expect(statusLevel('down')).toBe('critical');
    expect(statusLevel('critical')).toBe('critical');
    expect(statusLevel('warning')).toBe('warning');
    expect(statusLevel('stale')).toBe('warning');
    expect(statusLevel('missing')).toBe('missing');
    expect(statusLevel('normal')).toBe('normal');
  });
});

describe('STATE_RANK', () => {
  it('orders the states from the worst to the best', () => {
    const states: StatusState[] = ['down', 'critical', 'warning', 'stale', 'missing', 'normal'];
    const sorted = [...states].reverse().sort((a, b) => STATE_RANK[a] - STATE_RANK[b]);
    expect(sorted).toEqual(states);
  });
});

describe('isPast', () => {
  it('is false at the deadline and true after it: a sample is stale after the deadline, not at it', () => {
    expect(isPast(1000, 999)).toBe(false);
    expect(isPast(1000, 1000)).toBe(false);
    expect(isPast(1000, 1001)).toBe(true);
  });
});
