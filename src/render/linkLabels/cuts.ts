import { applyMatrix, invert, polylineLength, toRoot, type Matrix, type Point } from '../geometry';
import { drawnCentre, type Placed } from '../labelPlacement';
import { fmt, OVERLAY_CLASS, overlayHalves } from '../overlay';
import { screenCtm } from '../paintedBox';
import { nearestOnPolyline } from './legs';
import { placedOf, type LabelLayout, type LabelRecord } from './types';

/* The cut in the stroke under the text of an on-stroke label: a gap in the dash pattern of the half. */

/** the cut stands this far beyond each end of the text */
const CUT_PAD = 1.5;

/**
 * The text of a label along its own axis: the length and the centre (in the x of the text element, before its
 * rotation). The painted box of the glyphs when it can be read, else the slot centred on the anchor. The slot of a
 * percent label is the width of ">999%", so a short text such as "<1%" would get a cut that is too long.
 */
function textSpan(rec: LabelRecord, at: Point): { centre: number; length: number; measured: boolean } {
  const el = rec.el as (SVGGraphicsElement & { getBBox?: () => DOMRect }) | undefined;
  try {
    const b = typeof el?.getBBox === 'function' ? el.getBBox() : undefined;
    if (b && b.width > 0 && Number.isFinite(b.x) && Number.isFinite(b.width)) {
      return { centre: b.x + b.width / 2, length: b.width, measured: true };
    }
  } catch {
    // no layout: the slot
  }
  return { centre: at.x, length: rec.slot!, measured: false };
}

/** Takes the cut off every half of the stage. The overlay never writes a dash pattern, so every one is a cut. */
export function dropCuts(root: SVGSVGElement): void {
  root.querySelectorAll(`g.${OVERLAY_CLASS} .dmap-half[stroke-dasharray]`).forEach((el) => {
    el.removeAttribute('stroke-dasharray');
  });
}

/**
 * The parsed `points` of a half, with the attribute they came from: the overlay writes a new string for new points.
 * Only `syncCuts` parses them, so the attribute is also the one the last cut of the half was computed for.
 */
const parsedPoints = new WeakMap<Element, { attr: string; pts: Point[] }>();

/** The points of a `points` attribute, parsed once per attribute value. */
function pointsOf(el: Element): Point[] {
  const attr = el.getAttribute('points') ?? '';
  const known = parsedPoints.get(el);
  if (known && known.attr === attr) {
    return known.pts;
  }
  const nums = attr
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const pts: Point[] = [];
  for (let i = 1; i < nums.length; i += 2) {
    pts.push({ x: nums[i - 1], y: nums[i] });
  }
  const out = pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) ? pts : [];
  parsedPoints.set(el, { attr, pts: out });
  return out;
}

/** The arc length of the point of a polyline nearest to `p`, and the distance of `p` to it. */
function arcOf(pts: Point[], p: Point): { at: number; distance: number } {
  const { at, point } = nearestOnPolyline(pts, p);
  let arc = 0;
  for (let i = 1; i <= at; i++) {
    arc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return {
    at: arc + Math.hypot(point.x - pts[at].x, point.y - pts[at].y),
    distance: Math.hypot(point.x - p.x, point.y - p.y),
  };
}

/**
 * The dash pattern of a polyline of length `total` with gaps at `cuts` (arc lengths from its first point), or
 * undefined without a gap. The last dash runs past the end, so the pattern never repeats on the line.
 */
export function cutPattern(cuts: Array<[number, number]>, total: number): string | undefined {
  const merged: Array<[number, number]> = [];
  for (const [from, to] of cuts
    .map(([a, b]): [number, number] => [Math.max(0, Math.min(a, b)), Math.min(total, Math.max(a, b))])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0])) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) {
      last[1] = Math.max(last[1], to);
    } else {
      merged.push([from, to]);
    }
  }
  if (!merged.length) {
    return undefined;
  }
  const out: number[] = [];
  let at = 0;
  for (const [from, to] of merged) {
    out.push(from - at, to - from);
    at = to;
  }
  out.push(total - at + 1, 0);
  return out.map(fmt).join(' ');
}

/**
 * The stroke of a link stops under the text of its on-stroke labels, whatever lies behind it (no colour is read): a
 * gap in the dash pattern (`stroke-dasharray`) of each half that the text lies on, as long as the drawn text plus
 * `CUT_PAD` at each end. A stroke cut by a dash pattern has butt ends (the halves are drawn with butt caps), so the
 * gap is exact across the whole width of the stroke. The cut is in the space of the half: the two ends of the text
 * axis are mapped from root units through the inverse of the matrix of the overlay group, then onto the polyline of
 * the half. The arrow heads need no cut: an on-stroke label never stands on a head (each head is an obstacle at its
 * widest). No `<mask>`, no id and no `url()` reference: the links that Safari stopped painting after a long time in
 * the background were the ones whose halves wore a mask. Called after a pass that changed a text, a slot, a drawn
 * width or a placement (`dirtyCuts`), when the layer flips, and when a font arrives: only the halves of the links
 * with a text on the stroke are read (an overlay layer that was built again in this frame has no cut yet, and a half
 * whose points changed, a new width, gets its pattern again); a cut that is no longer wanted is taken off; an
 * attribute that did not change is not written. A pass after a refresh (`allCutsStale` false) reads the text boxes
 * of the links in `dirtyCuts` only, and of the links that were not cut before or whose halves have other points; the
 * cut of any other link is the one it has, so the patterns equal those of a full pass. A refresh runs the sync only
 * with a link in `dirtyCuts`: the overlay writes other points only for a new drawn width, which marks its link. The
 * flags are cleared only after the writes: a read that throws leaves them for the next sync. A link whose text box
 * could not be read (no layout yet) stays in `dirtyCuts`, so the next sync measures it again.
 */
export function syncCuts(root: SVGSVGElement, layout: LabelLayout): void {
  const all = layout.allCutsStale;
  const dirty = layout.dirtyCuts;
  const before = layout.cutCells;
  const unmeasured = new Set<string>();
  const shown = layout.layer.getAttribute('visibility') !== 'hidden';
  // the shown on-stroke labels of each link, with their spots
  const wanted = new Map<string, Array<{ rec: LabelRecord; placed: Placed }>>();
  for (const rec of layout.records.values()) {
    const placed = placedOf(rec);
    if (
      shown &&
      placed?.side === 0 &&
      rec.slot !== undefined &&
      rec.el &&
      rec.el.getAttribute('visibility') !== 'hidden'
    ) {
      wanted.set(rec.cellId, [...(wanted.get(rec.cellId) ?? []), { rec, placed }]);
    }
  }
  // all the reads first (the matrices and the text boxes), then all the writes: one layout, not one per link
  const patterns = new Map<SVGElement, string | undefined>();
  for (const [el, cell] of layout.cuts) {
    if (!el.isConnected) {
      // a half of an overlay layer that was built again: the new one is below, this one is gone
      layout.cuts.delete(el);
    } else if (!wanted.has(cell)) {
      patterns.set(el, undefined);
    }
  }
  let base: Matrix | undefined;
  for (const [cell, recs] of wanted) {
    const els = overlayHalves(root, cell);
    if (!els.length) {
      continue;
    }
    if (
      !all &&
      !dirty.has(cell) &&
      before.has(cell) &&
      // the cut of a half was computed for the points that `pointsOf` parsed last: other points are read again
      els.every((el) => parsedPoints.get(el)?.attr === (el.getAttribute('points') ?? ''))
    ) {
      // nothing that sets the cut of this link changed: its halves keep their patterns
      continue;
    }
    const space = els[0].parentElement!;
    if (!layout.spaces.has(space)) {
      base ??= screenCtm(root);
      layout.spaces.set(space, toRoot(space, root, base));
    }
    const m = layout.spaces.get(space);
    if (!m) {
      els.forEach((el) => patterns.set(el, undefined));
      continue;
    }
    const back = invert(m);
    // the ends of the text axis of each label, in the space of the halves
    const ends = recs.map(({ rec, placed }) => {
      const at = drawnCentre(placed, rec.drawn);
      const { centre, length, measured } = textSpan(rec, at);
      if (!measured) {
        unmeasured.add(cell);
      }
      const angle = (placed.degrees * Math.PI) / 180;
      const u = { x: Math.cos(angle), y: Math.sin(angle) };
      const mid = { x: at.x + (centre - at.x) * u.x, y: at.y + (centre - at.x) * u.y };
      const reach = length / 2 + CUT_PAD;
      return [
        applyMatrix(back, { x: mid.x - reach * u.x, y: mid.y - reach * u.y }),
        applyMatrix(back, { x: mid.x + reach * u.x, y: mid.y + reach * u.y }),
      ];
    });
    // a text axis on the half lies within half the widest stroke of it (a label on a straight run lies on it)
    const near = layout.max / 2 + 1;
    for (const el of els) {
      const pts = pointsOf(el);
      if (pts.length < 2) {
        patterns.set(el, undefined);
        continue;
      }
      const cuts: Array<[number, number]> = [];
      for (const [p0, p1] of ends) {
        const a = arcOf(pts, p0);
        const b = arcOf(pts, p1);
        if (Math.min(a.distance, b.distance) <= near) {
          cuts.push([a.at, b.at]);
        }
      }
      patterns.set(el, cutPattern(cuts, polylineLength(pts)));
    }
  }
  for (const [el, pattern] of patterns) {
    if (pattern === undefined) {
      el.removeAttribute('stroke-dasharray');
      layout.cuts.delete(el);
    } else {
      if (el.getAttribute('stroke-dasharray') !== pattern) {
        el.setAttribute('stroke-dasharray', pattern);
      }
      layout.cuts.set(el, el.getAttribute('data-dmap-cell') ?? '');
    }
  }
  layout.allCutsStale = false;
  layout.dirtyCuts = unmeasured;
  layout.cutCells = new Set(wanted.keys());
}
