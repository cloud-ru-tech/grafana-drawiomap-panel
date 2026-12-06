import { describe, expect, it, vi } from 'vitest';
import { createHighlightStore, problemLit } from './highlightStore';

describe('createHighlightStore', () => {
  it('starts empty and returns the same state until a change', () => {
    const store = createHighlightStore();
    expect(store.get()).toEqual({ legend: null, rows: null, problem: null });
    expect(store.get()).toBe(store.get());
  });

  it('a listener gets one call per change and none for the same value', () => {
    const store = createHighlightStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const ids = ['a', 'b'];
    store.setLegend(ids);
    expect(store.get().legend).toBe(ids);
    store.setLegend(ids);
    expect(listener).toHaveBeenCalledTimes(1);
    const marks = { members: ['a', 'b'], hits: ['a'] };
    store.setRows(marks);
    expect(store.get()).toEqual({ legend: ids, rows: marks, problem: null });
    store.setRows(marks);
    expect(listener).toHaveBeenCalledTimes(2);
    const cells = ['b'];
    const token = store.claimProblem(cells);
    expect(store.get()).toEqual({ legend: ids, rows: marks, problem: { token, cells } });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('the last claim has the problem light: an older claim neither updates nor clears it', () => {
    const store = createHighlightStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const first = store.claimProblem(['a']);
    const second = store.claimProblem(['x']);
    expect(second).not.toBe(first);
    // a refresh of the first row and its leave: the second claim keeps the light
    store.updateProblem(first, ['b']);
    store.releaseProblem(first);
    expect(store.get().problem).toEqual({ token: second, cells: ['x'] });
    expect(listener).toHaveBeenCalledTimes(2);
    // the cells of the last claim change; the same cells call nothing
    store.updateProblem(second, ['y']);
    store.updateProblem(second, ['y']);
    expect(store.get().problem?.cells).toEqual(['y']);
    expect(listener).toHaveBeenCalledTimes(3);
    // the same row claims again: a new token, and the old one is out
    const again = store.claimProblem(['y']);
    store.releaseProblem(second);
    expect(store.get().problem?.token).toBe(again);
    store.releaseProblem(again);
    expect(store.get().problem).toBeNull();
  });

  it('problemLit is true only while the claimed row lights cells', () => {
    const store = createHighlightStore();
    expect(problemLit(store.get())).toBe(false);
    const token = store.claimProblem([]);
    expect(problemLit(store.get())).toBe(false);
    store.updateProblem(token, ['a']);
    expect(problemLit(store.get())).toBe(true);
    store.releaseProblem(token);
    expect(problemLit(store.get())).toBe(false);
  });

  it('clear sets all to null with one call; a clear of an empty store calls nothing', () => {
    const store = createHighlightStore();
    store.setLegend(['a']);
    store.setRows({ members: ['a'], hits: ['a'] });
    store.claimProblem(['a']);
    const listener = vi.fn();
    store.subscribe(listener);
    store.clear();
    expect(store.get()).toEqual({ legend: null, rows: null, problem: null });
    expect(listener).toHaveBeenCalledTimes(1);
    store.clear();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('unsubscribe stops the calls', () => {
    const store = createHighlightStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.setLegend(['a']);
    expect(listener).not.toHaveBeenCalled();
  });
});
