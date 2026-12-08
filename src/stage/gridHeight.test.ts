import { afterEach, describe, expect, it, vi } from 'vitest';
import { canFitGridHeight, fitGridHeight, freeRows, GRID_ROW_PX } from './gridHeight';
import type { ZoomOptions } from '../types';

const zoom = (mode: ZoomOptions['mode'], extra: Partial<ZoomOptions> = {}): ZoomOptions => ({
  mode,
  percent: 100,
  wheel: true,
  pan: true,
  ...extra,
});
// a wide diagram: 400 × 100 user units
const base = { x: 0, y: 0, w: 400, h: 100 };

describe('freeRows', () => {
  it('counts the whole grid rows below a diagram that fills the width', () => {
    // fit in 800 × 600: the diagram is 200 px high, 400 px free: 10 rows of 38 px
    expect(freeRows(zoom('fit'), base, { width: 800, height: 600 })).toBe(Math.floor(400 / GRID_ROW_PX));
    expect(freeRows(zoom('fit-width'), base, { width: 800, height: 600 })).toBe(10);
    expect(freeRows(zoom('original'), base, { width: 800, height: 600 })).toBe(13);
    expect(freeRows(zoom('custom', { percent: 300 }), base, { width: 800, height: 600 })).toBe(7);
  });
  it('gives 0 when the diagram fills the height, overflows it, or is not known', () => {
    // a tall stage limit: the diagram is height-bound in fit, the free space is on the sides
    expect(freeRows(zoom('fit'), { x: 0, y: 0, w: 100, h: 400 }, { width: 800, height: 600 })).toBe(0);
    expect(freeRows(zoom('fit', { minScale: 10 }), base, { width: 800, height: 600 })).toBe(0);
    expect(freeRows(zoom('fit'), base, { width: 800, height: 230 })).toBe(0);
    expect(freeRows(zoom('fit'), undefined, { width: 800, height: 600 })).toBe(0);
  });
  it('counts a horizontal scroll bar when the diagram is wider than the stage', () => {
    // original in 300 × 140: 100 px high, 40 px free, but the scroll bar takes 17: no free row
    expect(freeRows(zoom('original'), base, { width: 300, height: 140 })).toBe(0);
    expect(freeRows(zoom('original'), base, { width: 400, height: 140 })).toBe(1);
  });
});

/** A fake scene: root > grid > item > panel, as the dashboards of Grafana 12 and 13 build it. */
function scene(height: number, opts: { row?: boolean; repeat?: boolean } = {}) {
  const make = (state: Record<string, unknown>, parent?: any) => {
    const node: any = { state, parent, children: [] as any[] };
    node.setState = (s: Record<string, unknown>) => (node.state = { ...node.state, ...s });
    node.forEachChild = (visit: (c: unknown) => void) => node.children.forEach(visit);
    parent?.children.push(node);
    return node;
  };
  const root = make({ isEditing: true });
  const grid = make({ children: [] }, root);
  const row = opts.row ? make({ title: 'Row', children: [] }, grid) : undefined;
  if (row) {
    grid.state.children = [row];
  }
  const item = make(
    { x: 0, y: 4, width: 24, height, ...(opts.repeat ? { variableName: 'host', itemHeight: height } : {}) },
    row ?? grid
  );
  const panel = make({ key: 'panel-7', pluginId: 'cloudru-drawiomap-panel' }, item);
  item.state.body = panel;
  (row ?? grid).state.children = [item];
  (window as any).__grafanaSceneContext = root;
  return { root, grid, row, item, panel, make };
}

describe('fitGridHeight', () => {
  afterEach(() => delete (window as any).__grafanaSceneContext);

  it('makes the grid item lower by the free rows and draws the grid again', () => {
    const { grid, item } = scene(12);
    const children = grid.state.children;
    expect(canFitGridHeight(7)).toBe(true);
    expect(fitGridHeight(7, 5)).toBe(true);
    expect(item.state.height).toBe(7);
    // a new list: the grid draws again and moves the panels below up
    expect(grid.state.children).not.toBe(children);
    expect(grid.state.children).toEqual(children);
  });
  it('keeps two rows at least, and does nothing without a scene or for another panel', () => {
    const { item } = scene(3);
    expect(fitGridHeight(7, 5)).toBe(true);
    expect(item.state.height).toBe(2);
    expect(fitGridHeight(7, 1)).toBe(false);
    expect(canFitGridHeight(8)).toBe(false);
    delete (window as any).__grafanaSceneContext;
    expect(canFitGridHeight(7)).toBe(false);
    expect(fitGridHeight(7, 1)).toBe(false);
  });
  it('draws the row and the grid again for a panel in a row; finds no item for a repeated panel', () => {
    const { grid, row, item } = scene(12, { row: true });
    const [gridChildren, rowChildren] = [grid.state.children, row.state.children];
    expect(fitGridHeight(7, 4)).toBe(true);
    expect(item.state.height).toBe(8);
    expect(row.state.children).not.toBe(rowChildren);
    expect(grid.state.children).not.toBe(gridChildren);
    scene(12, { repeat: true });
    expect(canFitGridHeight(7)).toBe(false);
  });
  it('keeps the grid item it found: the next calls read its parents only, not the other nodes', () => {
    const { grid, item, make } = scene(12);
    // other panels before the panel in the grid: the walk visits them, the check of the kept item does not
    const others = Array.from({ length: 10 }, (_, i) => {
      const other = make({ x: 0, y: i, width: 24, height: 4 }, grid);
      other.state.body = make({ key: `panel-${100 + i}` }, other);
      return other;
    });
    grid.children = [...others, item];
    grid.state.children = grid.children;
    const walked = others.map((node) => vi.spyOn(node, 'forEachChild'));
    const visits = () => walked.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    expect(canFitGridHeight(7)).toBe(true);
    const first = visits();
    expect(first).toBe(others.length);
    for (let i = 0; i < 20; i++) {
      expect(canFitGridHeight(7)).toBe(true);
    }
    expect(fitGridHeight(7, 2)).toBe(true);
    expect(item.state.height).toBe(10);
    // the item is checked again, the scene is not walked again
    expect(visits()).toBe(first);
  });
  it('walks the scene again when the item it found is no longer the grid item of the panel', () => {
    const { root, grid, item, panel, make } = scene(12);
    expect(canFitGridHeight(7)).toBe(true);
    // the panel moves to a new grid item: the old item has no body and is out of the grid
    const moved = make({ x: 0, y: 8, width: 12, height: 9, body: panel }, grid);
    panel.parent = moved;
    moved.children.push(panel);
    item.state.body = undefined;
    grid.state.children = [moved];
    grid.children = [moved];
    const walk = vi.spyOn(root, 'forEachChild');
    expect(fitGridHeight(7, 3)).toBe(true);
    expect(walk).toHaveBeenCalledTimes(1);
    expect(moved.state.height).toBe(6);
    expect(item.state.height).toBe(12);
    // the item leaves the scene: its parents no longer reach the root
    grid.parent = undefined;
    root.children = [];
    expect(canFitGridHeight(7)).toBe(false);
    expect(walk).toHaveBeenCalledTimes(2);
  });
  it('walks the scene again when the root holds a clone of the grid: the old item keeps its parent', () => {
    const { root, grid, item, panel, make } = scene(12);
    expect(canFitGridHeight(7)).toBe(true);
    // "Discard changes": the root takes a clone of its body; the old grid and item keep their parent pointers
    const clone = make({ children: [] }, undefined);
    const cloneItem = make({ x: 0, y: 4, width: 24, height: 10 }, clone);
    const clonePanel = make({ key: 'panel-7', pluginId: 'cloudru-drawiomap-panel' }, cloneItem);
    cloneItem.state.body = clonePanel;
    clone.state.children = [cloneItem];
    clone.parent = root;
    root.children = [clone];
    expect(grid.parent).toBe(root);
    expect(panel.parent).toBe(item);
    expect(fitGridHeight(7, 3)).toBe(true);
    expect(cloneItem.state.height).toBe(7);
    expect(item.state.height).toBe(12);
  });
  it('walks the scene again when a read of the item it found throws', () => {
    const { root, item } = scene(12);
    expect(canFitGridHeight(7)).toBe(true);
    Object.defineProperty(item.state, 'height', {
      get() {
        throw new Error('height');
      },
    });
    const walk = vi.spyOn(root, 'forEachChild');
    expect(canFitGridHeight(7)).toBe(false);
    expect(walk).toHaveBeenCalledTimes(1);
  });
  it('finds no grid item in a scene of another shape', () => {
    const { item } = scene(12);
    item.state.height = 'auto';
    expect(canFitGridHeight(7)).toBe(false);
  });
});
