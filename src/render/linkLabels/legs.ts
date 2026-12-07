import type { ArrowStyle } from '../../config/v4';
import type { CellEntry, PatchMap } from '../../types';
import {
  applyMatrix,
  bendLengths,
  parsePathPoints,
  pathGeometry,
  polylineLength,
  scaleOf,
  toRoot,
  type Matrix,
  type Point,
} from '../geometry';
import { pointToSegment, type LegInput } from '../labelPlacement';
import { headSize, linkSplit } from '../overlay';

/* The legs of a link: its root polyline cut at the split of the overlay, one leg per half. */

export type Half = 'a2b' | 'b2a';
export type Leg = Omit<LegInput, 'size'> & { id: string; arrow: ArrowStyle };
export type EdgeLegs = { a2b?: Leg; b2a?: Leg };

export const halvesOf = (patches: PatchMap, cellId: string) => {
  const link = patches.get(cellId)?.link;
  return { a2b: !!link?.a2b, b2a: !!link?.b2a };
};

/** The nearest point of a polyline to `p`, with the index of the segment that holds it. */
export function nearestOnPolyline(pts: Point[], p: Point): { at: number; point: Point } {
  let best = { at: 0, point: pts[0], distance: Infinity };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const distance = pointToSegment(p, a, b);
    if (distance < best.distance) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
      best = { at: i - 1, point: { x: a.x + t * dx, y: a.y + t * dy }, distance };
    }
  }
  return { at: best.at, point: best.point };
}

const legOf = (
  id: string,
  points: Point[],
  strokeRoot: number,
  minRoot: number,
  head: { headRoot: number; headMinRoot: number },
  arrow: ArrowStyle
): Leg => ({
  id,
  arrow,
  points,
  bends: bendLengths(points),
  length: polylineLength(points),
  strokeRoot,
  minRoot,
  ...head,
});

/**
 * The legs of a link in root units: the root polyline is every vertex of the path through the path's matrix, plus
 * the overlay's split as a vertex. Each leg runs from the end of the link towards the arrowhead (`LegInput`).
 */
export function edgeLegs(
  entry: CellEntry,
  root: SVGSVGElement,
  max: number,
  halves: { a2b: boolean; b2a: boolean },
  min = max,
  arrow: ArrowStyle = 'point',
  rootCtm?: Matrix
): EdgeLegs {
  const line = entry.line!;
  const id = entry.meta.id;
  const m = toRoot(line, root, rootCtm);
  if (!m) {
    return {};
  }
  const pts = parsePathPoints(line.getAttribute('d') ?? '').map((p) => applyMatrix(m, p));
  if (pts.length < 2 || !(polylineLength(pts) > 0)) {
    return {};
  }
  const strokeRoot = max * scaleOf(m);
  const minRoot = Math.min(min, max) * scaleOf(m);
  // the bases of the widest and of the thinnest arrow head, through the same scale as the widest stroke
  const head = {
    headRoot: headSize(max, max, arrow).base * scaleOf(m),
    headMinRoot: headSize(min, max, arrow).base * scaleOf(m),
  };
  if (halves.a2b && halves.b2a) {
    // the split in path-local arc length, as the overlay computes it against its own layer (a sibling of the path),
    // then the point in the path's own space, into root units through the same matrix as the vertices
    const mid = linkSplit(pathGeometry(line, line.parentNode as SVGGraphicsElement), max);
    const local = pathGeometry(line, line).pointAt(mid);
    const { at, point } = nearestOnPolyline(pts, applyMatrix(m, { x: local.x, y: local.y }));
    return {
      a2b: legOf(`${id}:a2b`, [...pts.slice(0, at + 1), point], strokeRoot, minRoot, head, arrow),
      b2a: legOf(`${id}:b2a`, [...pts.slice(at + 1).reverse(), point], strokeRoot, minRoot, head, arrow),
    };
  }
  return halves.a2b
    ? { a2b: legOf(`${id}:a2b`, pts, strokeRoot, minRoot, head, arrow) }
    : { b2a: legOf(`${id}:b2a`, [...pts].reverse(), strokeRoot, minRoot, head, arrow) };
}
