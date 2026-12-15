import { describe, expect, it } from 'vitest';
import { bendLengths, polylineLength, type Point } from './geometry';
import { headSize } from './overlay';
import {
  boundsOf,
  cornersOf,
  GRAVITY_LIMIT,
  GRAVITY_SLACK,
  labelsVisible,
  drawnCentre,
  LABEL_SIDES,
  LINK_LABEL_GEOMETRY,
  obstacleIndex,
  placeHalfLabel as placeOnLadder,
  type LabelSide,
  placeLinkLabels,
  runHeading,
  type LegInput,
  type Obstacle,
  type ObstacleIndex,
  type Placed,
  type Placement,
  type Rect,
} from './labelPlacement';

/** A leg from its vertices; the slot is 24 × 10 (the fixed percent slot in jsdom) and the stroke 10 (linkWidth.max). */
const leg = (points: Point[], over: Partial<LegInput> = {}): LegInput => ({
  points,
  bends: bendLengths(points),
  length: polylineLength(points),
  size: { width: 24, height: 10 },
  strokeRoot: 10,
  ...over,
});
/** The box is 26 × 12 with the halo; the centre stands gap (2 + 5) + 6 = 13 from the centreline. */
const OFFSET = 13;
/** The tests of the beside places leave the stroke place out: they ask for the top and bottom sides only. */
const placeHalfLabel = (
  l: LegInput,
  own: string,
  index: ObstacleIndex,
  sides: readonly LabelSide[] = [1, -1]
): Placement => placeOnLadder(l, own, index, sides);
const placed = (p: Placement): Placed => {
  if (!('centre' in p)) {
    throw new Error(`dropped: ${p.dropped}`);
  }
  return p;
};
const rect = (x: number, y: number, width: number, height: number, clearance = 0): Obstacle => ({
  kind: 'rect',
  rect: { x, y, width, height },
  clearance,
});
const segment = (a: Point, b: Point, owner: string, clearance = 5): Extract<Obstacle, { kind: 'segment' }> => ({
  kind: 'segment',
  a,
  b,
  clearance,
  owner,
});
const horizontal = (from: number, to: number, y = 0) => [
  { x: from, y },
  { x: to, y },
];

describe('runHeading', () => {
  it('a horizontal run reads left to right either way, the first side is up', () => {
    expect(runHeading(100, 0)).toEqual({ degrees: 0, first: { x: 0, y: -1 } });
    expect(runHeading(-100, 0).degrees).toBe(0);
    expect(runHeading(-100, 0).first).toEqual({ x: 0, y: -1 });
  });
  it('a vertical run reads bottom to top either way, the first side is the left, where the tops of the letters face', () => {
    expect(runHeading(0, 100)).toEqual({ degrees: -90, first: { x: -1, y: 0 } });
    expect(runHeading(0, -100)).toEqual({ degrees: -90, first: { x: -1, y: 0 } });
  });
  it('a diagonal keeps its text upright: 45 down-right and its reverse, −45 up-right and its reverse', () => {
    expect(runHeading(100, 100).degrees).toBeCloseTo(45);
    expect(runHeading(-100, -100).degrees).toBeCloseTo(45);
    expect(runHeading(100, -100).degrees).toBeCloseTo(-45);
    expect(runHeading(-100, 100).degrees).toBeCloseTo(-45);
    // the first side is above the run: up-right at 45, up-left at −45
    const a = runHeading(100, 100).first;
    expect(a.x).toBeGreaterThan(0);
    expect(a.y).toBeLessThan(0);
    const b = runHeading(100, -100).first;
    expect(b.x).toBeLessThan(0);
    expect(b.y).toBeLessThan(0);
  });
  it('a run turns only over the limit plus the slack: 60.4° stays, 60.6° turns, in both directions of travel', () => {
    const lean = (degrees: number, sign = 1) => {
      const r = (degrees * Math.PI) / 180;
      return runHeading(sign * 1000 * Math.cos(r), sign * 1000 * Math.sin(r)).degrees;
    };
    expect(GRAVITY_LIMIT).toBe(60);
    expect(GRAVITY_SLACK).toBe(0.5);
    for (const sign of [1, -1]) {
      expect(lean(59.9, sign)).toBeCloseTo(59.9);
      expect(lean(60, sign)).toBeCloseTo(60);
      expect(lean(60.4, sign)).toBeCloseTo(60.4);
      expect(lean(60.6, sign)).toBeCloseTo(-119.4);
      expect(lean(89.9, sign)).toBeCloseTo(-90.1);
    }
    // a backslash that is nearly vertical reads bottom to top, like the vertical run beside it
    expect(runHeading(1, 57.29).degrees).toBeCloseTo(-91, 0);
    expect(runHeading(-1, -57.29).degrees).toBeCloseTo(-91, 0);
    expect(runHeading(1, -57.29).degrees).toBeCloseTo(-89, 0);
    expect(runHeading(-1, 57.29).degrees).toBeCloseTo(-89, 0);
  });
  it('a run drawn at a nominal 60° (a hexagon layout) never turns, whatever the rounding of its coordinates', () => {
    expect(runHeading(50, 86.6).degrees).toBeCloseTo(60, 2);
    expect(runHeading(50, 86.61).degrees).toBeCloseTo(60, 2);
    expect(runHeading(-50, -86.61).degrees).toBeCloseTo(60, 2);
  });
  it('the decision to turn is the same in both directions of travel, also next to the limit, and no heading is −120 or below', () => {
    const s3 = Math.sqrt(3);
    const slopes: Array<[number, number]> = [
      [3.33, 3.33 * s3],
      [Math.sin(Math.PI / 6), Math.cos(Math.PI / 6)],
      [50, 86.6],
      [50, 86.61],
      [1, 3],
      [100, 0],
      [7, -3],
    ];
    for (const deg of [60, 60.4, 60.49, 60.5, 60.51, 60.6, 61, 89]) {
      const r = (deg * Math.PI) / 180;
      slopes.push([1000 * Math.cos(r), 1000 * Math.sin(r)]);
    }
    for (const [dx, dy] of slopes) {
      const forward = runHeading(dx, dy);
      const back = runHeading(-dx, -dy);
      // a down-right run (dy > 0 on dx > 0) turns when its heading is below 0
      expect(back.degrees < 0 && dy > 0).toBe(forward.degrees < 0 && dy > 0);
      expect(back.degrees).toBeCloseTo(forward.degrees, 9);
      expect(back.first.x).toBeCloseTo(forward.first.x, 9);
      expect(back.first.y).toBeCloseTo(forward.first.y, 9);
      expect(forward.degrees).toBeGreaterThan(-120);
      expect(back.degrees).toBeGreaterThan(-120);
    }
    expect(runHeading(-100, 0).degrees).toBeCloseTo(0, 9);
  });
  it('a slash that leans up-right keeps its heading in (−90, 0), whatever the angle, either way', () => {
    for (const deg of [10, 45, 60.1, 80, 89.9]) {
      const r = (deg * Math.PI) / 180;
      expect(runHeading(1000 * Math.cos(r), -1000 * Math.sin(r)).degrees).toBeCloseTo(-deg);
      expect(runHeading(-1000 * Math.cos(r), 1000 * Math.sin(r)).degrees).toBeCloseTo(-deg);
    }
  });
  it('every non-vertical heading is in (−120, 60.5]', () => {
    for (let deg = -179; deg <= 180; deg += 1) {
      const r = (deg * Math.PI) / 180;
      const h = runHeading(1000 * Math.cos(r), 1000 * Math.sin(r)).degrees;
      expect(h).toBeGreaterThan(-120);
      expect(h).toBeLessThanOrEqual(60.5);
    }
  });
  it('a turned run takes the other side first, as a vertical run does: the side the tops of the letters face', () => {
    const turned = runHeading(1, 3); // about 71.6° leans down-right, so the heading is about −108.4°
    expect(turned.degrees).toBeCloseTo(-108.43, 1);
    // down-left: the tops of the letters face left of the reading direction (up the screen, leaning left)
    expect(turned.first.x).toBeCloseTo(-0.949, 2);
    expect(turned.first.y).toBeCloseTo(0.316, 2);
    const before = runHeading(1, 1.7); // 59.5° is not turned: first side up-right
    expect(before.first.x).toBeGreaterThan(0.8);
    expect(before.first.y).toBeLessThan(0);
    // the first side is the left normal of the reading direction at every heading
    for (const [dx, dy] of [
      [1, 3],
      [-1, -3],
      [1, 1],
      [1, -3],
    ]) {
      const { degrees, first } = runHeading(dx, dy);
      const r = (degrees * Math.PI) / 180;
      expect(first.x).toBeCloseTo(Math.sin(r));
      expect(first.y).toBeCloseTo(-Math.cos(r));
      expect(first.x * Math.cos(r) + first.y * Math.sin(r)).toBeCloseTo(0);
    }
  });
  it('the vertical tolerance is 0.01 user units', () => {
    expect(runHeading(0.005, 100).degrees).toBe(-90);
    expect(runHeading(0.02, 100).degrees).not.toBe(-90);
    // 89.99° leans down-right and is over the gravity limit: the half turn gives −90.01°
    expect(runHeading(0.02, 100).degrees).toBeCloseTo(-90.01, 2);
  });
});

describe('placeHalfLabel: position', () => {
  it('a steep backslash run (200,20) to (220,80): the label reads at −108.4° and stands on the lower-left side', () => {
    const p = placed(
      placeHalfLabel(
        leg([
          { x: 200, y: 20 },
          { x: 220, y: 80 },
        ]),
        'e',
        obstacleIndex([]),
        [1]
      )
    );
    expect(p.degrees).toBeCloseTo(-108.43, 1);
    expect(p.normal.x).toBeCloseTo(-0.9487, 3);
    expect(p.normal.y).toBeCloseTo(0.3162, 3);
    // the anchor is the middle of the run; the centre stands one shift from it along the normal, on the left of it
    expect(p.anchor.x).toBeCloseTo(210, 1);
    expect(p.anchor.y).toBeCloseTo(50, 1);
    expect(p.centre.x).toBeLessThan(p.anchor.x);
    expect(p.centre.y).toBeGreaterThan(p.anchor.y);
    const shift = Math.hypot(p.centre.x - p.anchor.x, p.centre.y - p.anchor.y);
    expect(p.centre.x - p.anchor.x).toBeCloseTo(p.normal.x * shift, 6);
    expect(p.centre.y - p.anchor.y).toBeCloseTo(p.normal.y * shift, 6);
    expect(p.box.degrees).toBeCloseTo(-108.43, 1);
  });
  it('a horizontal link of 400 split at 200 puts the labels at 100 and 300, both above, angle 0', () => {
    const y0 = 50;
    const a2b = placed(placeHalfLabel(leg(horizontal(0, 200, y0)), 'e', obstacleIndex([])));
    // b2a runs from the end of the link to the split
    const b2a = placed(placeHalfLabel(leg(horizontal(400, 200, y0)), 'e', obstacleIndex([])));
    expect(a2b.centre).toEqual({ x: 100, y: y0 - OFFSET });
    expect(b2a.centre).toEqual({ x: 300, y: y0 - OFFSET });
    expect(a2b.degrees).toBe(0);
    expect(b2a.degrees).toBe(0);
    expect(a2b.box).toEqual({ centre: a2b.centre, width: 26, height: 12, degrees: 0 });
    expect(a2b.along).toBe(100);
  });
  it('a vertical link puts the label to the left of the stroke, reading bottom to top', () => {
    const p = placed(
      placeHalfLabel(
        leg([
          { x: 30, y: 0 },
          { x: 30, y: 200 },
        ]),
        'e',
        obstacleIndex([])
      )
    );
    expect(p.centre).toEqual({ x: 30 - OFFSET, y: 100 });
    expect(p.degrees).toBe(-90);
  });
  it('an L-shaped edge: a2b on the vertical run reads −90, b2a on the horizontal run reads 0', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 0, y: 150 },
      { x: 250, y: 150 },
    ];
    // length 400, split at 200: a2b holds the vertical run and 50 units of the horizontal one
    const a2b = placed(
      placeHalfLabel(
        leg([
          { x: 0, y: 0 },
          { x: 0, y: 150 },
          { x: 50, y: 150 },
        ]),
        'e',
        obstacleIndex([])
      )
    );
    const b2a = placed(placeHalfLabel(leg([points[2], { x: 50, y: 150 }]), 'e', obstacleIndex([])));
    expect(a2b.degrees).toBe(-90);
    expect(a2b.centre).toEqual({ x: -OFFSET, y: 100 });
    expect(b2a.degrees).toBe(0);
    expect(b2a.centre).toEqual({ x: 150, y: 150 - OFFSET });
  });
  it('a 45° diagonal turns the box by 45 and keeps its near edge 4 units from the stroke edge', () => {
    const p = placed(
      placeHalfLabel(
        leg([
          { x: 0, y: 0 },
          { x: 200, y: 200 },
        ]),
        'e',
        obstacleIndex([])
      )
    );
    expect(p.degrees).toBeCloseTo(45);
    // the distance of the centre from the line y = x, less half the box height, less half the stroke
    const distance = Math.abs(p.centre.x - p.centre.y) / Math.SQRT2;
    expect(distance - 12 / 2 - 10 / 2).toBeCloseTo(LINK_LABEL_GEOMETRY.normalGap);
    expect(p.centre.y).toBeLessThan(p.centre.x);
  });
  it('the stroke width sets the gap: a thin edge brings the label nearer', () => {
    const p = placed(placeHalfLabel(leg(horizontal(0, 200), { strokeRoot: 2 }), 'e', obstacleIndex([])));
    expect(p.centre.y).toBe(-(2 + 1 + 6));
  });
});

describe('placeHalfLabel: collisions', () => {
  it('a rect on the anchor slides the label towards the end of the link, not towards the split', () => {
    const index = obstacleIndex([rect(86, -30, 28, 30)]);
    const p = placed(placeHalfLabel(leg(horizontal(0, 200)), 'e', index));
    expect(p.centre).toEqual({ x: 72, y: -OFFSET });
    expect(p.degrees).toBe(0);
  });
  it('a rect grown by its clearance counts', () => {
    const index = obstacleIndex([rect(86, -34, 28, 10, 8)]);
    const p = placed(placeHalfLabel(leg(horizontal(0, 200)), 'e', index));
    expect(p.centre.x).toBeLessThan(100);
    const far = obstacleIndex([rect(86, -34, 28, 10, 2)]);
    expect(placed(placeHalfLabel(leg(horizontal(0, 200)), 'e', far)).centre.x).toBe(100);
  });
  it('a label touching an obstacle is free', () => {
    const p = placed(placeHalfLabel(leg(horizontal(0, 200)), 'e', obstacleIndex([rect(114, -30, 20, 30)])));
    expect(p.centre.x).toBe(100);
  });
  it('the first side blocked along the whole leg sends the label to the second side', () => {
    const index = obstacleIndex([rect(-10, -40, 220, 35)]);
    const p = placed(placeHalfLabel(leg(horizontal(0, 200)), 'e', index));
    expect(p.centre).toEqual({ x: 100, y: OFFSET });
  });
  it('both sides blocked along the whole leg: no free spot', () => {
    const index = obstacleIndex([rect(-10, -40, 220, 35), rect(-10, 5, 220, 35)]);
    expect(placeHalfLabel(leg(horizontal(0, 200)), 'e', index)).toEqual({ dropped: 'no-free-spot' });
  });
  it('a leg of 20 units with a 30-unit slot is a short leg, before any candidate', () => {
    const calls: Rect[] = [];
    const index: ObstacleIndex = { add() {}, remove() {}, near: (box) => (calls.push(box), []) };
    expect(placeHalfLabel(leg(horizontal(0, 20), { size: { width: 30, height: 10 } }), 'e', index)).toEqual({
      dropped: 'short-leg',
    });
    expect(calls).toEqual([]);
  });
  it('two halves on one trunk: the second sits past the first', () => {
    const index = obstacleIndex([]);
    const first = placed(placeHalfLabel(leg(horizontal(0, 200)), 'e1', index));
    index.add({ kind: 'rect', rect: boundsOf(first.box), clearance: 0 });
    const second = placed(placeHalfLabel(leg(horizontal(0, 200)), 'e2', index));
    expect(first.centre.x).toBe(100);
    expect(second.centre.x).toBe(72);
    expect(second.centre.y).toBe(first.centre.y);
  });
  it("another edge's stroke within its half width slides the label; a stroke under the own run does not", () => {
    const near = obstacleIndex([segment({ x: 80, y: -6 }, { x: 120, y: -6 }, 'other')]);
    expect(placed(placeHalfLabel(leg(horizontal(0, 200)), 'e', near)).centre.x).not.toBe(100);
    const under = obstacleIndex([
      segment({ x: 0, y: 0 }, { x: 200, y: 0 }, 'e'),
      segment({ x: 0, y: 0 }, { x: 200, y: 0 }, 'parallel'),
    ]);
    expect(placed(placeHalfLabel(leg(horizontal(0, 200)), 'e', under)).centre).toEqual({ x: 100, y: -OFFSET });
  });
  it('the own run is no obstacle; another run of the own edge is (a U-shaped edge)', () => {
    const index = obstacleIndex([
      segment({ x: 0, y: 0 }, { x: 200, y: 0 }, 'e'),
      segment({ x: 0, y: -20 }, { x: 200, y: -20 }, 'e'),
    ]);
    const p = placed(placeHalfLabel(leg(horizontal(0, 200)), 'e', index));
    expect(p.centre).toEqual({ x: 100, y: OFFSET });
  });
  it('the pieces of the own run with a turn of 5° or less are no obstacle; a piece of another run is', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 200, y: -8.57 },
    ];
    const own = obstacleIndex([segment(points[0], points[1], 'e'), segment(points[1], points[2], 'e')]);
    const p = placed(placeHalfLabel(leg(points), 'e', own));
    expect(p.along).toBeCloseTo(polylineLength(points) / 2);
    expect(p.centre.y).toBeLessThan(0);
    // a piece of another edge beside the run, within its clearance, is an obstacle
    const other = obstacleIndex([segment({ x: 100, y: -6 }, { x: 200, y: -14.57 }, 'f')]);
    expect(placed(placeHalfLabel(leg(points), 'e', other)).along).not.toBeCloseTo(polylineLength(points) / 2);
  });
  it('a piece of the own edge is known by its leg and index, not by where it lies: a crossing piece collides', () => {
    // the a2b leg of `M 0 100 L 443.05 100 L 221.53 0 L 221.53 200`, split at 427; the b2a leg crosses it at 221.53
    const a2b = leg(horizontal(0, 427, 100), { id: 'e:a2b' });
    const b2a = [
      { x: 221.53, y: 200 },
      { x: 221.53, y: 0 },
      { x: 443.05, y: 100 },
      { x: 427, y: 100 },
    ];
    const pieces: Obstacle[] = [
      { ...segment(a2b.points[0], a2b.points[1], 'e'), piece: { leg: 'e:a2b', index: 0 } },
      ...b2a.slice(1).map((b, i) => ({ ...segment(b2a[i], b, 'e'), piece: { leg: 'e:b2a', index: i } })),
    ];
    const p = placed(placeHalfLabel(a2b, 'e', obstacleIndex(pieces)));
    // the anchor at 213.5 would put the box over the crossing stroke at 221.53
    expect(Math.abs(p.centre.x - 221.53)).toBeGreaterThan(14 + 5);
    // the own piece under the run is still no obstacle
    expect(p.centre.y).toBe(100 - OFFSET);
  });
  it('a segment that crosses the box collides even with a clearance of 0', () => {
    const index = obstacleIndex([segment({ x: 100, y: -40 }, { x: 100, y: -12 }, 'other', 0)]);
    expect(placed(placeHalfLabel(leg(horizontal(0, 200)), 'e', index)).centre.x).not.toBe(100);
  });
  it('a bend under the box rejects the candidate: the label stops short of the corner', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ];
    const p = placed(placeHalfLabel(leg(points), 'e', obstacleIndex([])));
    // the middle is the corner; the first run holds d ≤ 100 − 4 − 14 = 82, the lower side comes first
    expect(p.centre).toEqual({ x: 80, y: -OFFSET });
    expect(p.degrees).toBe(0);
  });
  it('a turn of 5° or less is no bend: the label sits on the middle of the whole leg', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 200, y: 3 },
    ];
    const p = placed(placeHalfLabel(leg(points), 'e', obstacleIndex([])));
    expect(p.along).toBeCloseTo(polylineLength(points) / 2);
  });
});

describe('placeHalfLabel: arrow heads', () => {
  /** a reserved head: the tip on the leg, the base `length` back towards `back`, `base` wide */
  const head = (tip: Point, back: 1 | -1, length: number, base: number): Obstacle => ({
    kind: 'polygon',
    points: [tip, { x: tip.x + back * length, y: tip.y - base / 2 }, { x: tip.x + back * length, y: tip.y + base / 2 }],
  });
  it('a convex polygon blocks only where the box meets it, not its bounding box', () => {
    // the top box at the middle spans x 37..63, y -19..-7; the triangle stays above its hypotenuse there
    const triangle: Obstacle = {
      kind: 'polygon',
      points: [
        { x: 20, y: -40 },
        { x: 60, y: -40 },
        { x: 20, y: -8 },
      ],
    };
    expect(placed(placeHalfLabel(leg(horizontal(0, 100)), 'e1', obstacleIndex([triangle]), [1])).along).toBe(50);
    // its bounding box covers the spot
    expect(
      placed(placeHalfLabel(leg(horizontal(0, 100)), 'e1', obstacleIndex([rect(20, -40, 40, 32)]), [1])).along
    ).not.toBe(50);
  });
  it('a rect of no height (a line) across the anchor still blocks the box', () => {
    // the top box at the middle spans x 37..63, y -19..-7: the line at y = -13 crosses it
    expect(
      placed(placeHalfLabel(leg(horizontal(0, 100)), 'e1', obstacleIndex([rect(45, -13, 10, 0)]), [1])).along
    ).not.toBe(50);
  });
  it('a polygon collapsed to a point blocks the box that holds the point, and no other', () => {
    const point = (x: number, y: number): Obstacle => ({
      kind: 'polygon',
      points: [
        { x, y },
        { x, y },
        { x, y },
      ],
    });
    expect(placed(placeHalfLabel(leg(horizontal(0, 100)), 'e1', obstacleIndex([point(50, -13)]), [1])).along).not.toBe(
      50
    );
    expect(placed(placeHalfLabel(leg(horizontal(0, 100)), 'e1', obstacleIndex([point(50, -40)]), [1])).along).toBe(50);
  });
  it('a short leg whose beside spots all meet the widest heads stands beyond their wings (side 3)', () => {
    // a leg of 18 to the split at x = 18, too short for a whole box: only the last resort (the bend spot) places it.
    // The heads at max are 12 long and 24 wide on both sides of the split.
    const heads = obstacleIndex([head({ x: 18, y: 0 }, -1, 12, 24), head({ x: 18, y: 0 }, 1, 12, 24)]);
    const p = placed(placeOnLadder(leg(horizontal(0, 18), { headRoot: 24 }), 'e1', heads, LABEL_SIDES, true));
    expect(p.side).toBe(3);
    // the near edge of the box stands the wide gap (4) beyond the wing (12): the centre 4 + 12 + 6 = 22 off the line
    expect(p.centre.y).toBeCloseTo(-22);
    expect(p.maxRoot).toBe(24);
    expect(drawnCentre(p, 2)).toEqual(p.centre);
  });
  it('without a head wider than the stroke there is no side 3: the same short leg is dropped', () => {
    const heads = obstacleIndex([head({ x: 18, y: 0 }, -1, 12, 24), head({ x: 18, y: 0 }, 1, 12, 24)]);
    expect('centre' in placeOnLadder(leg(horizontal(0, 18)), 'e1', heads, LABEL_SIDES, true)).toBe(false);
    expect('centre' in placeOnLadder(leg(horizontal(0, 18), { headRoot: 10 }), 'e1', heads, LABEL_SIDES, true)).toBe(
      false
    );
  });
});

describe('obstacleIndex', () => {
  const items: Obstacle[] = [
    rect(10, 10, 20, 20),
    rect(60, 60, 10, 10, 6), // its grown box reaches cell (0, 0) at 54
    rect(500, 500, 10, 10),
    segment({ x: 0, y: 200 }, { x: 300, y: 200 }, 'e'), // crosses five cells of the row y = 3
  ];
  it('near returns every obstacle a box touches and none from far cells', () => {
    const index = obstacleIndex(items);
    expect([...index.near({ x: 0, y: 0, width: 50, height: 50 })]).toEqual([items[0], items[1]]);
    expect([...index.near({ x: 100, y: 190, width: 10, height: 10 })]).toEqual([items[3]]);
    expect([...index.near({ x: 300, y: 300, width: 10, height: 10 })]).toEqual([]);
    expect([...index.near({ x: 495, y: 495, width: 1, height: 1 })]).toEqual([items[2]]);
  });
  it('an obstacle filed in several cells comes back once; add files a later obstacle', () => {
    const index = obstacleIndex(items);
    expect([...index.near({ x: 0, y: 150, width: 300, height: 100 })]).toEqual([items[3]]);
    const late = rect(300, 300, 5, 5);
    index.add(late);
    expect([...index.near({ x: 300, y: 300, width: 10, height: 10 })]).toEqual([late]);
  });
  it('a placement with the grid equals a placement with a flat list', () => {
    const obstacles: Obstacle[] = [];
    for (let i = 0; i < 40; i++) {
      obstacles.push(rect((i * 37) % 300, ((i * 53) % 120) - 60, 20, 12));
      obstacles.push(
        segment(
          { x: (i * 29) % 300, y: -30 + (i % 5) * 15 },
          { x: ((i * 29) % 300) + 40, y: -30 + (i % 5) * 15 },
          `o${i}`
        )
      );
    }
    const flat: ObstacleIndex = { add: (o) => obstacles.push(o), remove() {}, near: () => obstacles };
    const legs = [horizontal(0, 300), horizontal(300, 0, 20), horizontal(0, 300, -45)].map((p) => leg(p));
    const withFlat = legs.map((l) => placeHalfLabel(l, 'e', flat));
    const withGrid = legs.map((l) => placeHalfLabel(l, 'e', obstacleIndex(obstacles)));
    expect(withGrid).toEqual(withFlat);
    expect(withGrid.some((p) => 'centre' in p && p.along !== 150)).toBe(true);
  });
  it('two runs give deep-equal output, and so does a shuffled obstacle list', () => {
    const obstacles: Obstacle[] = Array.from({ length: 30 }, (_, i) =>
      rect((i * 41) % 280, -40 + (i % 3) * 30, 24, 14)
    );
    const legs = [horizontal(0, 300), horizontal(0, 300, 30)].map((p) => leg(p));
    const run = (list: Obstacle[]) => legs.map((l) => placeHalfLabel(l, 'e', obstacleIndex(list)));
    const first = run(obstacles);
    expect(run(obstacles)).toEqual(first);
    const shuffled = [...obstacles].sort(
      (a, b) => ((a.kind === 'rect' ? a.rect.x : 0) % 7) - ((b.kind === 'rect' ? b.rect.x : 0) % 7)
    );
    expect(shuffled).not.toEqual(obstacles);
    expect(run(shuffled)).toEqual(first);
  });
});

describe('labelsVisible', () => {
  it('draws the labels at 9 user units, the smallest text on the diagram', () => {
    expect(LINK_LABEL_GEOMETRY.fontSize).toBe(9);
  });
  it('shows at 7 CSS px per glyph and above', () => {
    expect(labelsVisible(7 / 9)).toBe(true);
    expect(labelsVisible(7 / 9 - 0.01)).toBe(false);
    expect(labelsVisible(1)).toBe(true);
    expect(labelsVisible(0.2)).toBe(false);
  });
});

describe('placeLinkLabels: one place for both halves', () => {
  // a vertical link at x = 0 from y = 0 to 400, split at 200: a2b runs 0 → 200, b2a runs 400 → 200
  const up = leg([
    { x: 0, y: 0 },
    { x: 0, y: 200 },
  ]);
  const down = leg([
    { x: 0, y: 400 },
    { x: 0, y: 200 },
  ]);
  const pair = (obstacles: Obstacle[]) => {
    const index = obstacleIndex(obstacles);
    const [a, b] = placeLinkLabels(up, down, 'e', index);
    return { a, b, index };
  };
  // walls that block the stroke place of one half: a plain node on the stroke
  const onStroke = (y: number) => rect(-6, y, 12, 200);

  it('puts both halves on their strokes when they are free', () => {
    const { a, b } = pair([]);
    expect(placed(a).side).toBe(0);
    expect(placed(b).side).toBe(0);
    expect(placed(a).centre).toEqual({ x: 0, y: 100 });
    expect(placed(b).centre).toEqual({ x: 0, y: 300 });
  });
  it('puts both halves on the top side (left of a vertical link) when one half has no free spot on its stroke', () => {
    const { a, b } = pair([onStroke(200)]);
    expect(placed(a).side).toBe(1);
    expect(placed(b).side).toBe(1);
    expect(placed(a).centre.x).toBe(-OFFSET);
    expect(placed(b).centre.x).toBe(-OFFSET);
  });
  it('puts both halves on the bottom side when the top side is blocked along the whole half of one of them', () => {
    const { a, b } = pair([onStroke(200), rect(-40, 200, 35, 200)]);
    expect(placed(a).side).toBe(-1);
    expect(placed(b).side).toBe(-1);
    expect(placed(a).centre.x).toBe(OFFSET);
    expect(placed(b).centre.x).toBe(OFFSET);
  });
  it('keeps the top side when it is blocked only on a part of the half', () => {
    const { a, b } = pair([onStroke(200), rect(-60, 260, 40, 30)]);
    expect(placed(a).side).toBe(1);
    expect(placed(b).side).toBe(1);
  });
  it('lets each half take its own place only when no single place holds both', () => {
    // b2a: its stroke and its top side are blocked; a2b: its stroke and its bottom side are blocked
    const { a, b } = pair([onStroke(200), rect(-40, 200, 35, 200), onStroke(0), rect(5, 0, 40, 200)]);
    expect(placed(a).side).toBe(1);
    expect(placed(b).side).toBe(-1);
  });
  it('a half that fits nowhere drops; the other half takes its own first place', () => {
    const { a, b } = pair([rect(-80, 200, 160, 200)]);
    expect(placed(a).side).toBe(0);
    expect(b).toEqual({ dropped: 'no-free-spot' });
  });
  it('leaves no label of the pair in the index', () => {
    const { index } = pair([]);
    expect([...index.near({ x: -100, y: -100, width: 300, height: 600 })]).toEqual([]);
  });
  it('the first label of the pair is an obstacle for the second', () => {
    // both legs share the run: the two labels on the same spot cannot overlap
    const index = obstacleIndex([]);
    const [a, b] = placeLinkLabels(
      up,
      leg([
        { x: 0, y: 200 },
        { x: 0, y: 0 },
      ]),
      'e',
      index
    );
    expect(Math.abs(placed(a).centre.y - placed(b).centre.y)).toBeGreaterThanOrEqual(26);
  });
});

describe('the sides: on the stroke, then beside it with the tops of the letters away from it', () => {
  const near = (l: LegInput, side: LabelSide) => placed(placeOnLadder(l, 'e', obstacleIndex([]), [side]));
  it('on the stroke the centre is on the leg at the middle of the half and no own stroke is in the way', () => {
    // the own stroke runs under the box: a stroke obstacle of the own run (piece known) does not block
    const l = { ...leg(horizontal(0, 200)), id: 'e:a2b' };
    const own: Obstacle = { ...segment({ x: 0, y: 0 }, { x: 200, y: 0 }, 'e'), piece: { leg: 'e:a2b', index: 0 } };
    const p = placed(placeOnLadder(l, 'e', obstacleIndex([own]), [0]));
    expect(p.centre).toEqual({ x: 100, y: 0 });
    expect(p.side).toBe(0);
  });
  it('another edge across the stroke place still blocks it', () => {
    const cross = segment({ x: 100, y: -30 }, { x: 100, y: 30 }, 'other');
    const p = placed(placeOnLadder(leg(horizontal(0, 200)), 'e', obstacleIndex([cross]), [0]));
    expect(p.centre.x).not.toBe(100);
  });
  it('a horizontal link: the top side is above', () => {
    expect(near(leg(horizontal(0, 200)), 1).centre.y).toBeLessThan(0);
    expect(near(leg(horizontal(0, 200)), -1).centre.y).toBeGreaterThan(0);
    expect(near(leg(horizontal(200, 0)), 1).centre.y).toBeLessThan(0);
  });
  it('a vertical link at −90°: the top side is left of the stroke', () => {
    const l = leg([
      { x: 0, y: 200 },
      { x: 0, y: 0 },
    ]);
    const p = near(l, 1);
    expect(p.degrees).toBe(-90);
    expect(p.centre.x).toBeLessThan(0);
    expect(near(l, -1).centre.x).toBeGreaterThan(0);
  });
  it('both diagonals: the top side is the side the tops of the letters face', () => {
    // down-right (45°): the tops face up-right; up-right drawn (−45°): the tops face up-left
    const down = near(
      leg([
        { x: 0, y: 0 },
        { x: 200, y: 200 },
      ]),
      1
    );
    expect(down.degrees).toBeCloseTo(45);
    expect(down.centre.x - 100).toBeGreaterThan(0);
    expect(down.centre.y - 100).toBeLessThan(0);
    const rise = near(
      leg([
        { x: 0, y: 200 },
        { x: 200, y: 0 },
      ]),
      1
    );
    expect(rise.degrees).toBeCloseTo(-45);
    expect(rise.centre.x - 100).toBeLessThan(0);
    expect(rise.centre.y - 100).toBeLessThan(0);
  });
  it('the gap: the near edge of the box stands 2 beyond the stroke edge', () => {
    const p = near(leg(horizontal(0, 200)), 1);
    // box height 12 (10 + halo), stroke 10: the near edge is at −(5 + 2)
    expect(Math.abs(p.centre.y) - 12 / 2 - 10 / 2).toBeCloseTo(2);
    expect(LINK_LABEL_GEOMETRY.normalGap).toBe(2);
  });
});

describe('the wide gap: a chip wider than the stroke', () => {
  // a short leg with a chip on its stroke: the chip is 16 high, the stroke 10, so the near gap of 2 touches the chip
  const short = leg(horizontal(0, 60));
  const chip = rect(15, -8, 30, 16);
  it('a single half falls back to the wide gap (4) when no spot beside the stroke holds the near gap', () => {
    const p = placed(placeOnLadder(short, 'e', obstacleIndex([chip])));
    expect(p.side).toBe(2);
    expect(p.centre.y).toBe(-(4 + 5 + 6));
  });
  it('a pair takes the wide gap on one side for both halves before it mixes the sides', () => {
    const other = leg(horizontal(120, 60));
    const [a, b] = placeLinkLabels(short, other, 'e', obstacleIndex([chip, rect(75, -8, 30, 16)]));
    expect(placed(a).side).toBe(2);
    expect(placed(b).side).toBe(2);
  });
});

describe('drawnCentre: the text stands at the drawn stroke, the reservation at the widest', () => {
  const l = leg(horizontal(0, 200));
  it('beside the stroke the centre follows the drawn width; the reserved centre stays', () => {
    const p = placed(placeOnLadder(l, 'e', obstacleIndex([]), [1]));
    expect(p.centre.y).toBe(-13);
    expect(drawnCentre(p, 10)).toEqual({ x: 100, y: -13 });
    expect(drawnCentre(p, 2)).toEqual({ x: 100, y: -9 });
    const low = placed(placeOnLadder(l, 'e', obstacleIndex([]), [-1]));
    expect(drawnCentre(low, 2)).toEqual({ x: 100, y: 9 });
  });
  it('the wide gap and the stroke place', () => {
    const wide = placed(placeOnLadder(l, 'e', obstacleIndex([]), [2]));
    // the wide gap counts from the widest stroke edge, whatever the drawn width
    expect(drawnCentre(wide, 2)).toEqual({ x: 100, y: -15 });
    expect(drawnCentre(wide, 10)).toEqual({ x: 100, y: -15 });
    const on = placed(placeOnLadder(l, 'e', obstacleIndex([]), [0]));
    expect(drawnCentre(on, 2)).toEqual({ x: 100, y: 0 });
  });
});

describe('the reservation sweeps the drawn width range', () => {
  // a stroke drawn between 2 and 30 wide; the slot is 24 × 10
  const wide = leg(horizontal(0, 200, 100), { strokeRoot: 30, minRoot: 2 });
  const inside = (outer: Rect, inner: Rect) =>
    inner.x >= outer.x - 1e-9 &&
    inner.y >= outer.y - 1e-9 &&
    inner.x + inner.width <= outer.x + outer.width + 1e-9 &&
    inner.y + inner.height <= outer.y + outer.height + 1e-9;
  /** the text box (with the halo) of a placed label for a stroke drawn `w` wide; the link is horizontal */
  const textBox = (p: Placed, w: number): Rect => {
    const c = drawnCentre(p, w);
    return { x: c.x - p.box.width / 2, y: c.y - p.height / 2, width: p.box.width, height: p.height };
  };
  /** the gap rect of a label on its stroke for a stroke drawn `w` wide */
  const gapRect = (p: Placed, w: number): Rect => {
    const height = Math.max(10, w + 2);
    return { x: p.anchor.x - 12, y: p.anchor.y - height / 2, width: 24, height };
  };
  const meets = (a: Rect, b: Rect) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  it('beside the stroke the reservation holds the text for every drawn width', () => {
    for (const side of [1, -1, 2, -2] as const) {
      const p = placed(placeOnLadder(wide, 'e', obstacleIndex([]), [side]));
      for (const w of [2, 10, 30]) {
        expect(inside(boundsOf(p.box), textBox(p, w))).toBe(true);
      }
    }
  });
  it('on the stroke the reservation holds the largest gap rect', () => {
    const p = placed(placeOnLadder(wide, 'e', obstacleIndex([]), [0]));
    for (const w of [2, 10, 30]) {
      expect(inside(boundsOf(p.box), gapRect(p, w))).toBe(true);
    }
  });
  it('a node that the text would meet at a thin stroke blocks the spot beside the stroke', () => {
    // the top box at the widest stroke is y 71..83; at the width 2 the text stands at y 85..97
    const node = rect(90, 86, 20, 28);
    const p = placed(placeOnLadder(wide, 'e', obstacleIndex([node]), [1]));
    for (const w of [2, 30]) {
      expect(meets(textBox(p, w), node.kind === 'rect' ? node.rect : (undefined as never))).toBe(false);
    }
    expect(p.centre.x).not.toBe(100);
  });
  it('a node that the gap rect would cover blocks the spot on the stroke', () => {
    const node = rect(90, 108, 20, 5);
    const p = placed(placeOnLadder(wide, 'e', obstacleIndex([node]), [0]));
    expect(meets(gapRect(p, 30), node.kind === 'rect' ? node.rect : (undefined as never))).toBe(false);
    expect(p.anchor.x).not.toBe(100);
  });
});

describe('placeHalfLabel: sides', () => {
  it('tries only the given sides, in the given order', () => {
    const l = leg(horizontal(0, 200));
    expect(placed(placeHalfLabel(l, 'e', obstacleIndex([]), [-1])).centre).toEqual({ x: 100, y: OFFSET });
    expect(placeHalfLabel(l, 'e', obstacleIndex([rect(-10, 5, 220, 40)]), [-1])).toEqual({ dropped: 'no-free-spot' });
  });
});

describe('the bend spot: the last resort when no straight run holds the box', () => {
  // a run of 31 and a jog of 10 down: the box (26) plus the end margins (8) needs 34 on one run
  const jog = [
    { x: 0, y: 0 },
    { x: 31, y: 0 },
    { x: 31, y: 10 },
  ];
  const bendy = (over: Partial<LegInput> = {}) => leg(jog, { id: 'e:a', ...over });
  const pieces = (): Obstacle[] =>
    jog.slice(1).map((b, i) => ({ ...segment(jog[i], b, 'e'), piece: { leg: 'e:a', index: i } }));
  const top: readonly LabelSide[] = [1];

  it('the strict ladder drops the leg as short; the last resort places it beside the bend, on the outer side', () => {
    const index = obstacleIndex(pieces());
    expect(placeOnLadder(bendy(), 'e', index, top)).toEqual({ dropped: 'short-leg' });
    const p = placed(placeOnLadder(bendy(), 'e', index, top, true));
    expect(p.side).toBe(1);
    expect(p.degrees).toBe(0);
    expect(p.centre.y).toBe(-OFFSET);
    // the centre of the label stands on the run, the box overhangs its end
    expect(p.anchor.x).toBeGreaterThanOrEqual(0);
    expect(p.anchor.x).toBeLessThanOrEqual(31);
    expect(p.centre.x + 13).toBeGreaterThan(31 - 4);
  });
  it('never puts the label on the stroke, and the normal obstacle test still decides', () => {
    const index = obstacleIndex([...pieces(), rect(-40, -40, 120, 30)]);
    expect(placeOnLadder(bendy(), 'e', index, [0], true)).toEqual({ dropped: 'short-leg' });
    // the top side is covered whole: the reason is the strict one
    expect(placeOnLadder(bendy(), 'e', index, top, true)).toEqual({ dropped: 'short-leg' });
  });
  it('a leg that fits keeps its strict reason and its strict spot', () => {
    const fit = leg(horizontal(0, 200), { id: 'e:a' });
    const free = obstacleIndex([]);
    expect(placeOnLadder(fit, 'e', free, LABEL_SIDES, true)).toEqual(placeOnLadder(fit, 'e', free, LABEL_SIDES));
    const blocked = obstacleIndex([rect(-10, -60, 220, 120)]);
    expect(placeOnLadder(fit, 'e', blocked, LABEL_SIDES, true)).toEqual({ dropped: 'no-free-spot' });
  });

  describe('the guard: the label is nearer to its own stroke than to the stroke of another link', () => {
    // the centre stands 13 above the own stroke (y = −13); a neighbour at y is 13 + |y| − 26 ... from the centre
    const neighbour = (y: number) => segment({ x: -20, y }, { x: 60, y }, 'other', 0);
    it('a parallel link 25 above (12 from the centre) blocks the spot although its clearance is not met', () => {
      const index = obstacleIndex([...pieces(), neighbour(-25)]);
      expect(placeOnLadder(bendy(), 'e', index, top, true)).toEqual({ dropped: 'short-leg' });
    });
    it('the factor is 0.6: 20 from the centre blocks (13/20 = 0.65), 23 passes (13/23 = 0.57)', () => {
      expect(placeOnLadder(bendy(), 'e', obstacleIndex([...pieces(), neighbour(-33)]), top, true)).toEqual({
        dropped: 'short-leg',
      });
      expect(placed(placeOnLadder(bendy(), 'e', obstacleIndex([...pieces(), neighbour(-36)]), top, true)).side).toBe(1);
    });
    it('a stroke of the same edge does not count as another link', () => {
      const mate = { ...segment({ x: -20, y: -25 }, { x: 60, y: -25 }, 'e', 0), piece: { leg: 'e:b', index: 0 } };
      expect(placed(placeOnLadder(bendy(), 'e', obstacleIndex([...pieces(), mate]), top, true)).side).toBe(1);
    });
    it('the guard reads the painted centres of the widest and the thinnest stroke, not the reserved centre', () => {
      // widths 2 to 10: the reserved centre stands 11 off the stroke, the text at the widest stroke 13, at the thinnest 9
      const wide = () => bendy({ minRoot: 2 });
      // the neighbour at −34: 11/23 passes at the reserved centre, but 13/21 = 0.62 fails where the text is painted
      expect(placeOnLadder(wide(), 'e', obstacleIndex([...pieces(), neighbour(-34)]), top, true)).toEqual({
        dropped: 'short-leg',
      });
      // at −36 both painted centres pass (13/23, 9/27)
      expect(placed(placeOnLadder(wide(), 'e', obstacleIndex([...pieces(), neighbour(-36)]), top, true)).side).toBe(1);
    });
  });

  describe('the diagram bounds: the whole reserved box stays inside', () => {
    const inside = (x: number, y: number, width: number, height: number) => ({ bounds: { x, y, width, height } });
    it('a spot whose box leaves the bounds is refused, on any edge of the box', () => {
      const index = obstacleIndex(pieces());
      // the box stands at y −19 to −7 and x 2.5 to 28.5 for the first candidate
      expect(placed(placeOnLadder(bendy(inside(-100, -100, 300, 200)), 'e', index, top, true)).side).toBe(1);
      expect(placeOnLadder(bendy(inside(-100, -10, 300, 200)), 'e', index, top, true)).toEqual({
        dropped: 'short-leg',
      });
      expect(placeOnLadder(bendy(inside(0, -100, 20, 200)), 'e', index, top, true)).toEqual({ dropped: 'short-leg' });
    });
    it('the strict pass ignores the bounds', () => {
      const fit = leg(horizontal(0, 200), { id: 'e:a', bounds: { x: 0, y: -5, width: 10, height: 10 } });
      expect(placed(placeOnLadder(fit, 'e', obstacleIndex([]), LABEL_SIDES)).side).toBe(0);
    });
  });

  describe('placeLinkLabels: only the last pass uses it', () => {
    const far = leg(horizontal(0, 300, 200), { id: 'e:b' });
    it('the half that fits keeps its strict place; the half without a run takes the bend spot', () => {
      const index = obstacleIndex(pieces());
      const [a, b] = placeLinkLabels(bendy(), far, 'e', index);
      expect(placed(a).side).toBe(1);
      // the same place as with the strict ladder alone
      expect(b).toEqual(placeOnLadder(far, 'e', index, LABEL_SIDES));
      expect(placed(b).side).toBe(0);
      expect([...index.near({ x: -100, y: -100, width: 600, height: 600 })]).toHaveLength(2);
    });
    it('a pair that fits stays on its strokes', () => {
      const up = leg(horizontal(0, 200), { id: 'e:a' });
      const down = leg(horizontal(400, 200), { id: 'e:b' });
      const [a, b] = placeLinkLabels(up, down, 'e', obstacleIndex([]));
      expect(placed(a).side).toBe(0);
      expect(placed(b).side).toBe(0);
    });
    it('a half with no free side stays dropped with the strict reason', () => {
      const index = obstacleIndex([...pieces(), rect(-40, -40, 120, 100)]);
      const [a] = placeLinkLabels(bendy(), far, 'e', index);
      expect(a).toEqual({ dropped: 'short-leg' });
    });
  });
});

describe('labels near their link (the two cases of the report of 2026-10-29)', () => {
  // The geometry of two vertical links of a live sheet, moved so that the link stands at x = 0 and starts at y = 0.
  // The percent slot is 28 × 10 (the box 30 × 12 with the halo); linkWidth is 2 to 10, so the stroke reservation is
  // 10 and the heads are 8 (thin) to 24 (widest) wide.
  const percent = { size: { width: 28, height: 10 }, strokeRoot: 10, minRoot: 2, headRoot: 24, headMinRoot: 8 };
  const vertical = (from: number, to: number, x = 0) => [
    { x, y: from },
    { x, y: to },
  ];
  /** the reserved head of a half at linkWidth.max: the tip at the split, the base 12 back along the leg, 24 wide */
  const head = (x: number, tip: number, back: 1 | -1, owner: string, half: string): Obstacle => ({
    kind: 'polygon',
    points: [
      { x, y: tip },
      { x: x + 12, y: tip + back * 12 },
      { x: x - 12, y: tip + back * 12 },
    ],
    owner,
    leg: `${owner}:${half}`,
  });
  const strokes = (owner: string, x: number, split: number, end: number): Obstacle[] => [
    { ...segment({ x, y: 0 }, { x, y: split }, owner), piece: { leg: `${owner}:b2a`, index: 0 } },
    { ...segment({ x, y: end }, { x, y: split }, owner), piece: { leg: `${owner}:a2b`, index: 0 } },
  ];
  /** the box of the text (with the halo) of a label on a vertical link, at the drawn stroke and head */
  const textBox = (p: Placed, stroke: number, headBase: number): Rect => {
    const c = drawnCentre(p, stroke, headBase);
    return { x: c.x - p.height / 2, y: c.y - p.box.width / 2, width: p.height, height: p.box.width };
  };
  const meets = (a: Rect, b: Rect) =>
    a.x < b.x + b.width - 1e-9 &&
    b.x < a.x + a.width - 1e-9 &&
    a.y < b.y + b.height - 1e-9 &&
    b.y < a.y + a.height - 1e-9;

  it('a link of 36 units: each label stands beside the head of its half as it is drawn, not beyond the widest head', () => {
    // a2b runs from the top port (y 0) to the split at 18, b2a from the bottom port (y 36); both tips at the split.
    // The port chips are 10 wide (0.5 off the line) with a stroke of 1; the device bodies are above and below.
    const a2b = leg(vertical(0, 18), { ...percent, id: 'e:a2b' });
    const b2a = leg(vertical(36, 18), { ...percent, id: 'e:b2a' });
    const obstacles: Obstacle[] = [
      ...strokes('e', 0, 18, 36),
      head(0, 18, -1, 'e', 'a2b'),
      head(0, 18, 1, 'e', 'b2a'),
      rect(-4.49, -23.5, 10, 24, 1),
      rect(-4.49, 36.5, 10, 24, 1),
      rect(-472.69, -84, 1140.8, 72, 1.25),
      rect(-57.69, 48, 115.3, 72, 1.25),
    ];
    const [a, b] = placeLinkLabels(a2b, b2a, 'e', obstacleIndex(obstacles)).map(placed);
    // the two boxes overlap along the link, so the halves take opposite sides
    expect([a.side, b.side]).toEqual([3, -3]);
    // at <1 % (stroke 2, head 8) the near edge of the text stands the wide gap (4) beyond the wing (4): the centre
    // 4 + 4 + 6 = 14 off the line; it was 22 (beyond the wing of the widest head)
    expect(drawnCentre(a, 2, 8).x).toBeCloseTo(-14);
    expect(drawnCentre(b, 2, 8).x).toBeCloseTo(14);
    // at the widest half the text moves out with its head
    expect(drawnCentre(a, 10, 24).x).toBeCloseTo(-22);
    // at every drawn width the text clears the drawn head of its half, the widest head of the other half and the chips
    const drawnHead = (base: number, back: 1 | -1): Rect => ({
      x: -base / 2,
      y: back < 0 ? 18 - (8 + (base - 8) / 4) : 18,
      width: base,
      height: 8 + (base - 8) / 4,
    });
    for (const [stroke, base] of [
      [2, 8],
      [6, 16],
      [10, 24],
    ]) {
      const ta = textBox(a, stroke, base);
      const tb = textBox(b, stroke, base);
      expect(meets(ta, drawnHead(base, -1))).toBe(false);
      expect(meets(tb, drawnHead(base, 1))).toBe(false);
      expect(meets(ta, tb)).toBe(false);
      for (const chip of [obstacles[4], obstacles[5]]) {
        const r = (chip as Extract<Obstacle, { kind: 'rect' }>).rect;
        const grown = { x: r.x - 1, y: r.y - 1, width: r.width + 2, height: r.height + 2 };
        expect(meets(ta, grown)).toBe(false);
        expect(meets(tb, grown)).toBe(false);
      }
    }
  });
  it('the reservation of a label beside the heads holds its text for every drawn width', () => {
    const a2b = leg(vertical(0, 18), { ...percent, id: 'e:a2b' });
    const p = placed(placeOnLadder(a2b, 'e', obstacleIndex([head(0, 18, -1, 'e', 'a2b')]), LABEL_SIDES, true));
    expect(p.side).toBe(3);
    const r = boundsOf(p.box);
    for (const [stroke, base] of [
      [2, 8],
      [10, 24],
    ]) {
      const t = textBox(p, stroke, base);
      expect(t.x).toBeGreaterThanOrEqual(r.x - 1e-9);
      expect(t.x + t.width).toBeLessThanOrEqual(r.x + r.width + 1e-9);
    }
  });
  it('an obstacle in the band of the drawn heads sends the label to the other side, then beyond the widest head', () => {
    const a2b = leg(vertical(0, 18), { ...percent, id: 'e:a2b' });
    const own = head(0, 18, -1, 'e', 'a2b');
    // a thin node at x -12 .. -10 stands in the band left of the stroke (x -26 .. -8), not beyond the widest head
    const near = rect(-12, -40, 2, 100);
    expect(placed(placeOnLadder(a2b, 'e', obstacleIndex([own, near]), LABEL_SIDES, true)).side).toBe(-3);
    // the right side is blocked too: the label stands beyond the widest head, 22 off the line whatever the drawn width
    const q = placed(placeOnLadder(a2b, 'e', obstacleIndex([own, near, rect(7, -40, 40, 100)]), LABEL_SIDES, true));
    expect(q.side).toBe(4);
    expect(drawnCentre(q, 2, 8).x).toBeCloseTo(-22);
    expect(drawnCentre(q, 10, 24).x).toBeCloseTo(-22);
  });
  it('a link with its text on the stroke of one half: that half moves beside it; the free half stays on its stroke', () => {
    // b2a runs from the top port (y 0) to the split at 61.5, a2b from the bottom port (y 123). The text of the link
    // stands on the stroke across the split (9.8 wide); a neighbour link runs 17.5 to the right.
    const a2b = leg(vertical(123, 61.5), { ...percent, id: 'e:a2b' });
    const b2a = leg(vertical(0, 61.5), { ...percent, id: 'e:b2a' });
    const obstacles: Obstacle[] = [
      ...strokes('e', 0, 61.5, 123),
      ...strokes('n', 17.5, 61.5, 123),
      head(0, 61.5, -1, 'e', 'b2a'),
      head(0, 61.5, 1, 'e', 'a2b'),
      head(17.5, 61.5, -1, 'n', 'b2a'),
      head(17.5, 61.5, 1, 'n', 'a2b'),
      rect(-4.8, 32.3, 9.8, 40.4),
      rect(12.7, 48, 9.8, 24.4),
    ];
    const [a, b] = placeLinkLabels(a2b, b2a, 'e', obstacleIndex(obstacles)).map(placed);
    // a2b: on its stroke in the middle of its half (it was beside the stroke at the wide gap, 15 off the line)
    expect(a.side).toBe(0);
    expect(a.centre).toEqual({ x: 0, y: 92.25 });
    // b2a: its stroke and the top side at the near gap meet the text of the link, the bottom side meets the
    // neighbour: it takes the top side at the wide gap
    expect(b.side).toBe(2);
    expect(b.centre.x).toBeCloseTo(-15);
  });
});

describe('the own head on another run of the leg (review of 2026-10-29)', () => {
  // A one-leg link: a jog of 4, a vertical run of 40, and the run of 24 that holds the head; the tip at (80, 60)
  // points left. The percent slot is 28 × 10; linkWidth is 2 to 10, so the heads are 8 (thin) to 24 (widest) wide.
  const PATH: Point[] = [
    { x: 100, y: 100 },
    { x: 104, y: 100 },
    { x: 104, y: 60 },
    { x: 80, y: 60 },
  ];
  const WIDTHS = [2, 3, 4, 5, 6, 7, 8, 9, 10];
  const percent = { size: { width: 28, height: 10 }, strokeRoot: 10, minRoot: 2, headRoot: 24, headMinRoot: 8 };
  /** the head of the half drawn `width` wide: the tip at the end of the leg, along the direction of its last run */
  const drawnHead = (points: Point[], width: number): Point[] => {
    const tip = points[points.length - 1];
    const before = points[points.length - 2];
    const run = Math.hypot(tip.x - before.x, tip.y - before.y);
    const ux = (tip.x - before.x) / run;
    const uy = (tip.y - before.y) / run;
    const { length, base } = headSize(width, 10);
    return [
      tip,
      { x: tip.x - ux * length - (uy * base) / 2, y: tip.y - uy * length + (ux * base) / 2 },
      { x: tip.x - ux * length + (uy * base) / 2, y: tip.y - uy * length - (ux * base) / 2 },
    ];
  };
  /** a separating-axis test of two convex polygons; touching is free */
  const convexMeet = (a: Point[], b: Point[]) =>
    ![a, b].some((poly) =>
      poly.some((p, i) => {
        const q = poly[(i + 1) % poly.length];
        const ax = { x: p.y - q.y, y: q.x - p.x };
        const span = (pts: Point[]) => pts.map((v) => v.x * ax.x + v.y * ax.y);
        const [sa, sb] = [span(a), span(b)];
        const eps = 1e-9 * Math.hypot(ax.x, ax.y);
        return Math.max(...sa) <= Math.min(...sb) + eps || Math.max(...sb) <= Math.min(...sa) + eps;
      })
    );
  /** the box of the text (with the halo) at a drawn width */
  const textAt = (p: Placed, width: number): Point[] =>
    cornersOf({
      centre: drawnCentre(p, width, headSize(width, 10).base),
      width: p.box.width,
      height: p.height,
      degrees: p.degrees,
    });
  /** the scene of the review, turned by `degrees` about (100, 80): the leg, its strokes, its widest head, two bodies */
  const scene = (degrees: number) => {
    const r = (degrees * Math.PI) / 180;
    const turn = (p: Point): Point => ({
      x: 100 + (p.x - 100) * Math.cos(r) - (p.y - 80) * Math.sin(r),
      y: 80 + (p.x - 100) * Math.sin(r) + (p.y - 80) * Math.cos(r),
    });
    const points = PATH.map(turn);
    // the two bodies with the clearance of 1 that the stage gives them, each as two triangles (a turned rect)
    const body = (x: number, y: number, width: number, height: number): Obstacle[] => {
      const [a, b, c, d] = [
        { x: x - 1, y: y - 1 },
        { x: x + width + 1, y: y - 1 },
        { x: x + width + 1, y: y + height + 1 },
        { x: x - 1, y: y + height + 1 },
      ].map(turn);
      return [
        { kind: 'polygon', points: [a, b, c] },
        { kind: 'polygon', points: [a, c, d] },
      ];
    };
    const [tip, left, right] = drawnHead(points, 10);
    const obstacles: Obstacle[] = [
      ...points.slice(1).map((p, i) => ({ ...segment(points[i], p, 'e', 1), piece: { leg: 'e:a2b', index: i } })),
      { kind: 'polygon', points: [tip, left, right], owner: 'e', leg: 'e:a2b' },
      ...body(97, 41, 42, 68),
      ...body(61, 98, 78, 13),
    ];
    return { leg: leg(points, { ...percent, id: 'e:a2b' }), obstacles };
  };

  it.each([0, 30, 45, 90, 135, 210])(
    'turned by %i°: the text clears the drawn head at every width between linkWidth.min and max',
    (degrees) => {
      const { leg: l, obstacles } = scene(degrees);
      const p = placed(placeOnLadder(l, 'e', obstacleIndex(obstacles), LABEL_SIDES, true));
      for (const width of WIDTHS) {
        expect(convexMeet(textAt(p, width), drawnHead(l.points, width)), `width ${width}`).toBe(false);
      }
    }
  );
  it('the head on the run of the label is still no obstacle: the text moves out with it', () => {
    // a straight leg of 36 with its head at the end: the label beside the drawn head, as in the case of 36 units
    const l = leg(
      [
        { x: 0, y: 0 },
        { x: 0, y: 18 },
      ],
      { ...percent, id: 'e:a2b' }
    );
    const [tip, left, right] = drawnHead(l.points, 10);
    const head: Obstacle = { kind: 'polygon', points: [tip, left, right], owner: 'e', leg: 'e:a2b' };
    const p = placed(placeOnLadder(l, 'e', obstacleIndex([head]), LABEL_SIDES, true));
    expect(Math.abs(p.side)).toBe(3);
    for (const width of WIDTHS) {
      expect(convexMeet(textAt(p, width), drawnHead(l.points, width)), `width ${width}`).toBe(false);
    }
  });
});
