import { describe, expect, it, vi } from 'vitest';
import { createHighlightStore, litCells, problemLit, type HighlightState } from './highlightStore';

describe('createHighlightStore', () => {
  it('starts empty and returns the same state until a change', () => {
    const store = createHighlightStore();
    expect(store.get()).toEqual({ legend: null, rows: null, problem: null, selection: null });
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
    expect(store.get()).toEqual({ legend: ids, rows: marks, problem: null, selection: null });
    store.setRows(marks);
    expect(listener).toHaveBeenCalledTimes(2);
    const cells = ['b'];
    const token = store.claimProblem(cells);
    expect(store.get()).toEqual({ legend: ids, rows: marks, problem: { token, cells }, selection: null });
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

  it('clear ends the temporary sources with one call and keeps the selection; a clear of an empty store calls nothing', () => {
    const store = createHighlightStore();
    const selection = { entry: 'rack', key: '["rack-14"]' };
    store.setSelection(selection);
    store.setLegend(['a']);
    store.setRows({ members: ['a'], hits: ['a'] });
    store.claimProblem(['a']);
    const listener = vi.fn();
    store.subscribe(listener);
    store.clear();
    expect(store.get()).toEqual({ legend: null, rows: null, problem: null, selection });
    expect(listener).toHaveBeenCalledTimes(1);
    store.clear();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('the selection stays through the temporary sources; only setSelection changes it', () => {
    const store = createHighlightStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const selection = { entry: 'site/room/rack', key: '["site-01","room-02","rack-14"]' };
    store.setSelection(selection);
    expect(store.get().selection).toBe(selection);
    expect(listener).toHaveBeenCalledTimes(1);
    // the same entry and key: no call
    store.setSelection({ ...selection });
    expect(listener).toHaveBeenCalledTimes(1);
    store.setLegend(['a']);
    store.setLegend(null);
    const token = store.claimProblem(['b']);
    store.releaseProblem(token);
    store.setRows({ members: ['a'], hits: ['a'] });
    store.setRows(null);
    expect(store.get().selection).toBe(selection);
    store.setSelection(null);
    expect(store.get().selection).toBeNull();
    store.setSelection(null);
    expect(listener).toHaveBeenCalledTimes(8);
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

describe('litCells', () => {
  const scope = {
    all: ['a', 'b', 'c', 'legend-row'],
    legendMembers: ['a', 'b'],
    legendShown: true,
    selected: null as string[] | null,
  };
  const NONE: HighlightState = { legend: null, rows: null, problem: null, selection: null };
  const selection = { entry: 'rack', key: '["rack-14"]' };
  const selected = ['c'];
  const legend = ['a'];
  const rows = { members: ['b', 'c'], hits: ['c'] };
  const problem = { token: 1, cells: ['b'] };

  it('marks nothing with no source', () => {
    expect(litCells(NONE, scope)).toEqual({ members: ['a', 'b'], hits: null });
  });

  it('the entry of the panel legend lights its cells among the legend cells', () => {
    expect(litCells({ ...NONE, legend }, scope)).toEqual({ members: ['a', 'b'], hits: ['a'] });
  });

  it('an entry of a panel legend with no blocks lights nothing', () => {
    expect(litCells({ ...NONE, legend }, { ...scope, legendMembers: [], legendShown: false })).toEqual({
      members: [],
      hits: null,
    });
  });

  it('a legend row of the diagram comes before the panel legend', () => {
    expect(litCells({ ...NONE, legend, rows }, scope)).toEqual({ members: ['b', 'c'], hits: ['c'] });
    expect(litCells({ ...NONE, rows }, { ...scope, legendShown: false })).toEqual({ members: ['b', 'c'], hits: ['c'] });
  });

  it('a problem list row comes first and dims every other cell of the stage', () => {
    const lit = { members: ['a', 'b', 'c', 'legend-row'], hits: ['b'] };
    expect(litCells({ legend, rows, problem, selection }, { ...scope, selected })).toEqual(lit);
    expect(litCells({ ...NONE, problem }, scope)).toEqual(lit);
  });

  it('a problem row with no cells does not hide the row of the diagram or the panel legend', () => {
    const empty = { token: 2, cells: [] };
    expect(litCells({ ...NONE, legend, rows, problem: empty }, scope)).toEqual({ members: ['b', 'c'], hits: ['c'] });
    expect(litCells({ ...NONE, legend, problem: empty }, scope)).toEqual({ members: ['a', 'b'], hits: ['a'] });
    expect(litCells({ ...NONE, problem: empty, selection }, { ...scope, selected })).toEqual({
      members: scope.all,
      hits: selected,
    });
  });

  it('the selection is last: it shows when no other source lights, and dims every other cell of the stage', () => {
    const withSelection = { ...scope, selected };
    expect(litCells({ ...NONE, selection }, withSelection)).toEqual({ members: scope.all, hits: ['c'] });
    expect(litCells({ ...NONE, selection, legend }, withSelection)).toEqual({ members: ['a', 'b'], hits: ['a'] });
    expect(litCells({ ...NONE, selection, rows }, withSelection)).toEqual(rows);
    expect(litCells({ ...NONE, selection, problem }, withSelection).hits).toEqual(['b']);
    // a legend entry of a panel legend with no blocks lights nothing: the selection shows
    expect(litCells({ ...NONE, selection, legend }, { ...withSelection, legendShown: false }).hits).toEqual(['c']);
    // a selection that the panel did not resolve (no stage yet) lights nothing
    expect(litCells({ ...NONE, selection }, scope)).toEqual({ members: ['a', 'b'], hits: null });
  });

  it('reads the cells of the stage only for a problem row or a selection, and copies the cells of the claim', () => {
    const all = {
      [Symbol.iterator]: (): Iterator<string> => {
        throw new Error('read');
      },
    };
    expect(() => litCells({ ...NONE, legend, rows }, { ...scope, all })).not.toThrow();
    const cells: readonly string[] = Object.freeze(['b']);
    const lit = litCells({ ...NONE, problem: { token: 3, cells } }, scope);
    expect(lit.hits).toEqual(['b']);
    expect(lit.hits).not.toBe(cells);
  });
});
