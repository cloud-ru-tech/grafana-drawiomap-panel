import { hoverKind } from '../../adapter/portograph';
import { maxBodyWidth, statusBorderWidth } from '../../binding/color';
import type { CellEntry, CellIndex, PatchMap } from '../../types';
import {
  applyMatrix,
  drawnStrokeWidth,
  originalStrokeWidth,
  parsePathPoints,
  scaleOf,
  strokeReach,
  toRoot,
  type Matrix,
  type Point,
} from '../geometry';
import type { Obstacle, Rect } from '../labelPlacement';
import { OVERLAY_CLASS, reservedHead } from '../overlay';
import { paintedBox, screenCtm } from '../paintedBox';
import { edgeLegs, halvesOf, type EdgeLegs } from './legs';

/** a box inside another by at most this much on a side still counts as contained (two decimals in the export) */
const CONTAIN_EPS = 0.5;

const hasHalves = (patches: PatchMap, cellId: string) => {
  const link = patches.get(cellId)?.link;
  return !!link && !!(link.a2b || link.b2a);
};

/** `inner` lies inside `outer` (a plain draw.io container holds its children; a background is no obstacle). */
const contains = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x - CONTAIN_EPS &&
  inner.y >= outer.y - CONTAIN_EPS &&
  inner.x + inner.width <= outer.x + outer.width + CONTAIN_EPS &&
  inner.y + inner.height <= outer.y + outer.height + CONTAIN_EPS &&
  (inner.width < outer.width || inner.height < outer.height);

/**
 * The non-edge cell bodies that are backgrounds, not obstacles (spec section 5, decision 8): the portograph canvas,
 * layers and groups by their kind, and in a plain draw.io diagram a vertex whose body holds two or more other
 * vertices (a container or a swimlane: the export carries no other sign of it; one badge inside a device is not one).
 */
function backgroundIds(index: CellIndex, boxes: Map<string, Rect>): Set<string> {
  const out = new Set<string>();
  const plain: Array<[string, Rect]> = [];
  for (const [cellId, entry] of index) {
    if (entry.line || !entry.shape) {
      continue;
    }
    const kind = hoverKind(entry);
    // a group title bar is `group` too, but it carries the caption: a label must not cover it
    if (kind === 'canvas' || (kind === 'group' && !entry.meta.id.startsWith('pg-groupTitle~'))) {
      out.add(cellId);
    } else if (kind === 'node' && entry.meta.kind === 'other' && !entry.ownerId) {
      const box = boxes.get(cellId);
      if (box) {
        plain.push([cellId, box]);
      }
    }
  }
  for (const [outerId, outer] of plain) {
    // two or more: a device with one badge inside stays an obstacle
    if (plain.filter(([innerId, inner]) => innerId !== outerId && contains(outer, inner)).length >= 2) {
      out.add(outerId);
    }
  }
  return out;
}

/**
 * Every obstacle of the stage in root units (spec section 5), built once per full placement. `legs` are the root
 * polylines of the labelled edges (with the split as a vertex): their pieces are the stroke obstacles of those edges,
 * so that a label's own run is told apart exactly.
 */
export function stageObstacles(
  root: SVGSVGElement,
  index: CellIndex,
  patches: PatchMap,
  max: number,
  legs: Map<string, EdgeLegs> = new Map(),
  rootCtm: Matrix | undefined = screenCtm(root)
): Obstacle[] {
  const out: Obstacle[] = [];
  const rect = (el: Element | undefined, clearance = 0) => {
    const box = el && paintedBox(el, root, rootCtm);
    if (box) {
      out.push({ kind: 'rect', rect: box, clearance });
    }
  };
  const bodies = new Map<string, Rect>();
  for (const [cellId, entry] of index) {
    const box = !entry.line && entry.shape ? paintedBox(entry.shape, root, rootCtm) : undefined;
    if (box) {
      bodies.set(cellId, box);
    }
  }
  const backgrounds = backgroundIds(index, bodies);
  const strokes = (cellId: string, points: Point[], clearance: number, leg?: string) => {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (a.x !== b.x || a.y !== b.y) {
        out.push({ kind: 'segment', a, b, clearance, owner: cellId, ...(leg ? { piece: { leg, index: i - 1 } } : {}) });
      }
    }
  };
  for (const [cellId, entry] of index) {
    if (entry.line) {
      const m = toRoot(entry.line, root, rootCtm);
      if (m) {
        const unit = scaleOf(m);
        const own =
          legs.get(cellId) ??
          (hasHalves(patches, cellId)
            ? edgeLegs(entry, root, max, halvesOf(patches, cellId), max, patches.get(cellId)?.link?.arrow, rootCtm)
            : undefined);
        if (own) {
          [own.a2b, own.b2a].forEach((leg) => leg && strokes(cellId, leg.points, leg.strokeRoot / 2, leg.id));
        } else {
          const width = hasHalves(patches, cellId) ? max : drawnStrokeWidth(entry.line);
          const pts = parsePathPoints(entry.line.getAttribute('d') ?? '').map((p) => applyMatrix(m, p));
          strokes(cellId, pts, (width * unit) / 2);
        }
      }
      for (const { el } of entry.ends ?? []) {
        rect(el);
      }
      // the value text of the edge is drawn in its own cell group: the exemption of the own stroke does not cover it
      rect(entry.label);
      if (!hasHalves(patches, cellId)) {
        entry.arrows.forEach((a) => rect(a));
      }
    } else if (!entry.shape && entry.label) {
      // a plain text cell: its text is as much in the way as a body
      rect(entry.label);
    } else if (entry.shape && backgrounds.has(cellId)) {
      // a group or a container is a background, but its title text is not: a label must not stand on the caption
      // (the frame line and the interior stay free; the halo covers the frame)
      rect(entry.label);
    } else if (entry.shape && !backgrounds.has(cellId)) {
      const m = toRoot(entry.shape, root, rootCtm);
      const body = bodies.get(cellId);
      if (body && m) {
        out.push({
          kind: 'rect',
          rect: body,
          clearance: strokeReach(m, bodyReach(entry)),
        });
      }
    }
    if (entry.meta.kind === 'link-label') {
      rect(entry.group);
    }
  }
  // the head of a half grows with its width: the obstacle is the triangle of the head at linkWidth.max (not its box:
  // a label beside the stroke may stand next to the narrow end), so a refresh needs no new one. It knows its edge and
  // its half: a label beside the drawn heads moves with the head of its own half.
  root.querySelectorAll(`g.${OVERLAY_CLASS} polygon.dmap-arrow`).forEach((a) => {
    const head = reservedHead(a);
    const m = head && toRoot(a, root, rootCtm);
    if (head && m) {
      const owner = a.getAttribute('data-dmap-cell');
      const half = a.getAttribute('data-dmap-half');
      out.push({
        kind: 'polygon',
        points: head.map((p) => applyMatrix(m, p)),
        ...(owner && half ? { owner, leg: `${owner}:${half}` } : {}),
      });
    } else {
      rect(a);
    }
  });
  return out;
}

/**
 * The widest stroke that a device body can ever show, in its user units: a fixed value of its original stroke (a
 * stroke binding or the status border, `maxBodyWidth`); an `<image>` has no stroke, only the border of the overlay.
 * It reads nothing that a patch changes, so a status change never needs new obstacles.
 */
function bodyReach(entry: CellEntry): number {
  const shape = entry.shape as SVGElement;
  if (shape.localName === 'image') {
    return statusBorderWidth(0);
  }
  return maxBodyWidth(originalStrokeWidth(shape, entry.original.strokeWidth));
}
