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
    store.setWarning('list', cells);
    expect(store.get()).toEqual({ legend: ids, rows: marks, warning: { owner: 'list', cells } });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('a warning light clears only for the list that lit it', () => {
    const store = createHighlightStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.setWarning('list', ['a']);
    // the band clears its own light: the light of the warning list stays
    store.setWarning('band', null);
    expect(store.get().warning).toEqual({ owner: 'list', cells: ['a'] });
    expect(listener).toHaveBeenCalledTimes(1);
    // the band lights: it takes the light; the list clear then does nothing
    store.setWarning('band', ['b']);
    store.setWarning('list', null);
    expect(store.get().warning).toEqual({ owner: 'band', cells: ['b'] });
    store.setWarning('band', null);
    expect(store.get().warning).toBeNull();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('clear sets all to null with one call; a clear of an empty store calls nothing', () => {
    const store = createHighlightStore();
    store.setLegend(['a']);
    store.setRows({ members: ['a'], hits: ['a'] });
    store.setWarning('list', ['a']);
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
