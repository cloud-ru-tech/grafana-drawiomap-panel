import { describe, expect, it, vi } from 'vitest';
import { createHighlightStore } from './highlightStore';

describe('createHighlightStore', () => {
  it('starts empty and returns the same state until a change', () => {
    const store = createHighlightStore();
    expect(store.get()).toEqual({ legend: null, rows: null, warning: null });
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
    expect(store.get()).toEqual({ legend: ids, rows: marks, warning: null });
    store.setRows(marks);
    expect(listener).toHaveBeenCalledTimes(2);
    const cells = ['b'];
    const token = store.claimWarning('list', cells);
    expect(store.get()).toEqual({ legend: ids, rows: marks, warning: { owner: 'list', token, cells } });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('the last claim has the warning light: an older claim neither updates nor clears it', () => {
    const store = createHighlightStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const first = store.claimWarning('list', ['a']);
    const second = store.claimWarning('list', ['x']);
    expect(second).not.toBe(first);
    // a refresh of the first row and its leave: the second claim keeps the light
    store.updateWarning(first, ['b']);
    store.releaseWarning(first);
    expect(store.get().warning).toEqual({ owner: 'list', token: second, cells: ['x'] });
    expect(listener).toHaveBeenCalledTimes(2);
    // the cells of the last claim change; the same cells call nothing
    store.updateWarning(second, ['y']);
    store.updateWarning(second, ['y']);
    expect(store.get().warning?.cells).toEqual(['y']);
    expect(listener).toHaveBeenCalledTimes(3);
    // the same row claims again: a new token, and the old one is out
    const again = store.claimWarning('list', ['y']);
    store.releaseWarning(second);
    expect(store.get().warning?.token).toBe(again);
    store.releaseWarning(again);
    expect(store.get().warning).toBeNull();
  });

  it('clear sets all to null with one call; a clear of an empty store calls nothing', () => {
    const store = createHighlightStore();
    store.setLegend(['a']);
    store.setRows({ members: ['a'], hits: ['a'] });
    store.claimWarning('list', ['a']);
    const listener = vi.fn();
    store.subscribe(listener);
    store.clear();
    expect(store.get()).toEqual({ legend: null, rows: null, warning: null });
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
