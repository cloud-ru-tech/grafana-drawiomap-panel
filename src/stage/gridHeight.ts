import { useSyncExternalStore } from 'react';
import { configuredSize, type ViewBox } from '../render/zoom';
import type { ZoomOptions } from '../types';
import { isNode, sceneRoot, type SceneNode, walkScene } from './hostScene';

/** One row of the dashboard grid in px: a cell of 30 px and the margin of 8 px below it. */
export const GRID_ROW_PX = 38;
/** The fit leaves the panel at least this many rows high. */
const MIN_ROWS = 2;
/** The height of a classic horizontal scroll bar (Windows, Linux); an overlay scroll bar takes none. */
const SCROLL_BAR_PX = 17;

/**
 * The whole grid rows of free space below the diagram in the stage: the panel can be this many rows lower and still
 * show all of the diagram at the same size. 0 when the diagram fills the height (or overflows it).
 */
export function freeRows(zoom: ZoomOptions, base: ViewBox | undefined, box: { width: number; height: number }): number {
  if (!base || !(base.w > 0) || !(base.h > 0) || !(box.width > 0) || !(box.height > 0)) {
    return 0;
  }
  const drawn = configuredSize(zoom, base, box);
  // a diagram wider than the stage scrolls: the horizontal scroll bar takes height
  const bar = drawn.width > box.width + 0.5 ? SCROLL_BAR_PX : 0;
  return Math.max(0, Math.floor((box.height - drawn.height - bar) / GRID_ROW_PX));
}

/*
 * Grafana gives a panel no API to change its own height: the dashboard grid sets it. The "Fit height" button uses
 * the scene objects of the dashboard (`hostScene.ts`). A shape that differs gives "not found", and the button does
 * not show.
 */

/** The walk of `walkScene` goes this deep at most: a grid item deeper below the root is not one it finds. */
const MAX_DEPTH = 32;

/**
 * True when `item` is the grid item of the scene panel `body` with the key `key`: its parent, with a whole-row height
 * and a y, that the fit can write. A repeated panel has none: its item holds the height of all its repeats, and the
 * dashboard saves another field.
 */
function isGridItem(item: unknown, body: SceneNode, key: string): item is SceneNode {
  if (!isNode(item) || body.state.key !== key || body.parent !== item) {
    return false;
  }
  const repeated = !!item.state.variableName || Array.isArray(item.state.repeatedPanels);
  return (
    !repeated &&
    item.state.body === body &&
    Number.isInteger(item.state.height) &&
    Number.isInteger(item.state.y) &&
    typeof item.setState === 'function'
  );
}

/** True when `parent` lists `child` among its children. Scenes keep the parent of a child that a parent replaced. */
function holds(parent: SceneNode, child: SceneNode): boolean {
  let held = false;
  parent.forEachChild?.((c) => {
    held ||= c === child;
  });
  return held;
}

/**
 * True when the parents of `node` reach `root` within the depth of the walk, and each parent still holds the node
 * below it: a grid that the root replaced (a clone after "Discard changes") keeps its parent, but the root no longer
 * holds it. Does not throw: a read that throws is false.
 */
function reaches(node: SceneNode, root: SceneNode): boolean {
  try {
    let at: SceneNode = node;
    for (let depth = 0; depth <= MAX_DEPTH; depth++) {
      if (at === root) {
        return true;
      }
      const parent: unknown = at.parent;
      if (!isNode(parent) || !holds(parent, at)) {
        return false;
      }
      at = parent;
    }
  } catch {
    // a parent of an unexpected shape
  }
  return false;
}

/**
 * The grid item found for each panel id, per scene root. A drag resize of the panel in dashboard edit asks for it at
 * each step: the cached item is checked again (it is still the grid item of the panel, and its parents still reach the
 * root and hold it), and only an item that is no longer one makes a new walk of the scene.
 */
const foundItems = new WeakMap<SceneNode, Map<number, SceneNode>>();

/** The grid item of the panel: the parent of the scene panel `panel-<id>`, with a whole-row height and a y. */
function gridItemOf(panelId: number): SceneNode | undefined {
  const root = sceneRoot();
  if (!root) {
    return undefined;
  }
  const key = `panel-${panelId}`;
  const known = foundItems.get(root);
  const cached = known?.get(panelId);
  try {
    const body = cached?.state.body;
    if (cached && isNode(body) && isGridItem(cached, body, key) && reaches(cached, root)) {
      return cached;
    }
  } catch {
    // a read that throws: the item is not one, walk the scene again
  }
  known?.delete(panelId);
  let found: SceneNode | undefined;
  walkScene(root, (node) => {
    if (node.state.key !== key) {
      return;
    }
    const item = node.parent;
    if (isGridItem(item, node, key)) {
      found = item;
    }
    return 'stop';
  });
  if (found) {
    const items = known ?? new Map<number, SceneNode>();
    items.set(panelId, found);
    foundItems.set(root, items);
  }
  return found;
}

function subscribeEditing(notify: () => void): () => void {
  try {
    const sub = sceneRoot()?.subscribeToState?.(notify);
    return () => sub?.unsubscribe();
  } catch {
    return () => {};
  }
}
const readEditing = () => sceneRoot()?.state.isEditing === true;

/**
 * True while the dashboard is in edit mode (from the scene); false when the scene is not found. The scene of a
 * dashboard exists before its panels mount; a new dashboard mounts the panel again.
 */
export function useDashboardEditing(): boolean {
  return useSyncExternalStore(subscribeEditing, readEditing, () => false);
}

/**
 * Makes the grid item of the panel `rows` rows lower (never below MIN_ROWS) and draws the grid again: the grid
 * moves the panels below up and keeps their places. The dashboard counts it as a change to save. False when the
 * grid item is not found or the write fails.
 */
export function fitGridHeight(panelId: number, rows: number): boolean {
  const item = gridItemOf(panelId);
  if (!item || rows < 1) {
    return false;
  }
  try {
    const height = item.state.height as number;
    const next = Math.max(MIN_ROWS, height - rows);
    if (next === height) {
      return false;
    }
    item.setState!({ height: next });
    // the grid draws again (a panel in a row: the row and the grid above it), so it moves the panels below up
    for (let node = item.parent, depth = 0; isNode(node) && depth < 4; node = node.parent, depth++) {
      if (Array.isArray(node.state.children) && typeof node.setState === 'function') {
        node.setState({ children: [...node.state.children] });
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** True when the panel has a grid item that the fit can write. */
export const canFitGridHeight = (panelId: number): boolean => gridItemOf(panelId) !== undefined;
