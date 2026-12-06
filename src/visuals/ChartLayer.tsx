import React, { useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GrafanaTheme2, TimeRange } from '@grafana/data';
import { useTheme2 } from '@grafana/ui';
import { CHART_LAYER_ATTR, FOCUS_ACTIVE } from '../render/linkFocus';
import { LEGEND_ACTIVE, LEGEND_HIT, LEGEND_MEMBER } from '../legend/highlight';
import {
  invert,
  multiply,
  readChartAnchor,
  toMatrix,
  toRoot,
  usable,
  type ChartAnchor,
  type Matrix,
} from '../render/geometry';
import { parseViewBox, type ViewBox } from '../render/zoom';
import type { CellEntry, CellIndex } from '../types';
import type { BindResultV4 } from '../binding/bindV4';
import type { UsePath } from '../binding/report';
import { isPast } from '../binding/status';
import { chartRowV4, staleDeadline, type CardContextV4, type CardRowV4 } from '../interact/cardModel';
import type { ChartV4 } from '../model/v4';
import { ChartHover } from './ChartHover';
import { lineHistory, SparklineView } from './SparklineView';
import { BarGaugeView } from './BarGaugeView';
import { MirrorSparkline } from './MirrorSparkline';
import { LINE_HEIGHT, plotHeightOf, StaleHint, TWO_LINES, ValueLine } from './StaleHint';
import { useClock } from './useSampleStale';

/** The diagram that the regions sit on: each region fills the box of its cell. */
interface StageProps {
  root?: SVGSVGElement;
  cells: CellIndex;
  viewport: HTMLElement | null;
  revision?: unknown;
  /**
   * false: the charts take no pointer, so a click hits the cell below (the split editor selects cells). Default: the
   * chart takes the pointer (its hover readout) and gives the card of its cell.
   */
  interactive?: boolean;
}

/** One chart region of a v4 cell (spec 3.9): the `chart` of its effective class and the YAML path of the chart. */
export interface ChartUse {
  cellId: string;
  chart: ChartV4;
  /** `classes.<class>.chart` or `overrides.<id>.chart`; an `updown` chart reads the uses `<path>.a2b` and `.b2a` */
  path: UsePath;
}

/**
 * The v4 input: the chart uses of the bind (spec 3.2 step 4 and 11). A region reads the series of its uses from the
 * bind and builds with the rules of a card row; it runs no query of its own.
 */
export interface ChartLayerProps extends StageProps {
  charts: ChartUse[];
  bound: BindResultV4;
  /** the theme, the panel data and the classes of the bind */
  ctx: CardContextV4;
}

/** The chart regions of the bind: one for each cell whose effective class has a `chart` (spec 3.9). */
export function chartUsesV4(bound: BindResultV4): ChartUse[] {
  const charts: ChartUse[] = [];
  for (const [cellId, uses] of bound.uses) {
    // an `updown` chart has two uses, `<path>.a2b` and `<path>.b2a`: the first gives the chart
    const use = uses.find((u) => u.kind === 'chart');
    if (!use?.row || use.row.kind === 'metadata' || use.row.kind === 'drilldown') {
      continue;
    }
    const chart = use.row;
    const path = chart.kind === 'updown' ? use.path.replace(/\.a2b$/, '') : use.path;
    charts.push({ cellId, chart, path });
  }
  return charts;
}

const NO_DEADLINES: readonly number[] = [];

/* ---------- the stage watch: one set of observers and one pass for every region ---------- */

/** A box on the screen, or null for a node that does not show (display none, hidden, zero opacity). */
type Clip = { left: number; top: number; right: number; bottom: number } | null;

/**
 * One pass over the regions. The computed style and the clip box of a node are read once and shared, so N regions
 * under one stage cost the nodes above them once, not N times.
 */
class RegionPass {
  private readonly clips = new Map<Element, Clip>();
  constructor(private readonly viewport: HTMLElement) {}

  /** The box a node clips its content to, after every ancestor; null when it or an ancestor does not show. */
  private clipOf(node: Element | null): Clip {
    if (!node) {
      return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    }
    const known = this.clips.get(node);
    if (known !== undefined) {
      return known;
    }
    let clip = this.clipOf(node.parentElement);
    if (clip) {
      const style = getComputedStyle(node);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse' ||
        style.opacity === '0'
      ) {
        clip = null;
      } else if (
        node === this.viewport ||
        /(hidden|clip|auto|scroll)/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`)
      ) {
        const box = node.getBoundingClientRect();
        clip = {
          left: Math.max(clip.left, box.left),
          top: Math.max(clip.top, box.top),
          right: Math.min(clip.right, box.right),
          bottom: Math.min(clip.bottom, box.bottom),
        };
      }
    }
    this.clips.set(node, clip);
    return clip;
  }

  /** Check the painted element against the panel and every clipping ancestor. */
  displayed(shape: SVGGraphicsElement): boolean {
    if (!shape.isConnected || document.visibilityState === 'hidden') {
      return false;
    }
    const clip = this.clipOf(shape);
    if (!clip) {
      return false;
    }
    const rect = shape.getBoundingClientRect();
    return (
      Math.min(clip.right, rect.right) > Math.max(clip.left, rect.left) &&
      Math.min(clip.bottom, rect.bottom) > Math.max(clip.top, rect.top)
    );
  }
}

/**
 * A region on the watch: its shape, and `measure`, which reads the geometry and the visibility of the region and
 * writes nothing. It returns the write of what it read (the style of the region, its state). A pass measures every
 * region before the first write, so N regions cost one layout, not one for each region.
 */
interface Watcher {
  shape: SVGGraphicsElement;
  measure: (pass: RegionPass) => () => void;
}

/**
 * The classes that the panel writes on the root and on the cell groups for a hover focus and a legend highlight. They
 * dim a cell (opacity 0.2, never 0) and move nothing, so a region does not read again for them.
 */
const MARKS = new Set([FOCUS_ACTIVE, LEGEND_ACTIVE, LEGEND_MEMBER, LEGEND_HIT]);

/** The attributes on a shape and its ancestors that move, resize or hide the shape. */
const SHAPE_ATTRS: MutationObserverInit = {
  attributes: true,
  attributeOldValue: true,
  attributeFilter: ['transform', 'style', 'class', 'x', 'y', 'width', 'height', 'display', 'visibility'],
};

const classesOf = (value: string | null) => new Set((value ?? '').split(/\s+/).filter(Boolean));

/**
 * The records that can change a region: all but the class records of a node whose classes, from the first old value
 * of the batch to now, differ only by `MARKS` (a root that gets FOCUS_ACTIVE again differs by none).
 */
function relevant(records: MutationRecord[]): MutationRecord[] {
  const before = new Map<Node, string | null>();
  for (const r of records) {
    if (r.attributeName === 'class' && !before.has(r.target)) {
      before.set(r.target, r.oldValue);
    }
  }
  const marksOnly = new Set<Node>();
  for (const [node, old] of before) {
    const was = classesOf(old);
    const now = classesOf((node as Element).getAttribute('class'));
    const changed = [...was].filter((c) => !now.has(c)).concat([...now].filter((c) => !was.has(c)));
    if (changed.every((c) => MARKS.has(c))) {
      marksOnly.add(node);
    }
  }
  return records.filter((r) => r.attributeName !== 'class' || !marksOnly.has(r.target));
}

/**
 * The observers of a stage, shared by all its regions: one `MutationObserver` on each shape and its ancestors up to
 * the root (the attributes that move or hide a cell; not the viewBox: a pan or a zoom moves the plane of the regions,
 * and the `revision` of the layer reads their visibility again when the view settles) and on the ancestors of the
 * viewport, one `ResizeObserver`, one `IntersectionObserver` for every shape, and the document and window listeners.
 * A mutation runs only the regions under its target, so a hover class on another cell runs none, and the marks of the
 * panel (`MARKS`) run none. Not the subtree of the root: a paint, a label layer or a focus layer writes there.
 *
 * A scroll of the page, or of an element around the stage, runs one pass in the next frame: not a pass for each scroll
 * event, and none for a scroll inside a card, the legend or another panel.
 */
interface StageWatch {
  add(watcher: Watcher): () => void;
  /** one pass over every region (or the given ones): they share the reads of the nodes above them */
  run(only?: Iterable<Watcher>): void;
  /** one pass over the regions that no pass has read yet (new regions of a new set of charts) */
  runFresh(): void;
  /** true when the browser reported the shape in the viewport (true without an IntersectionObserver) */
  intersecting(shape: Element): boolean;
  start(): () => void;
}

function createStageWatch(root: SVGSVGElement, viewport: HTMLElement): StageWatch {
  const watchers = new Set<Watcher>();
  const fresh = new Set<Watcher>();
  const seen = new Map<Element, boolean>();
  // The regions of each shape, and the regions under each node from a shape up to the root: a callback of an observer
  // finds the regions of its targets with no loop over all the regions. A shape keeps its place in the tree while its
  // region is on the watch (a new stage has a new root and a new watch).
  const byShape = new Map<Element, Set<Watcher>>();
  const under = new Map<Node, Set<Watcher>>();
  const link = (map: Map<Node, Set<Watcher>>, node: Node, watcher: Watcher) => {
    const set = map.get(node);
    if (set) {
      set.add(watcher);
    } else {
      map.set(node, new Set([watcher]));
    }
  };
  const unlink = (map: Map<Node, Set<Watcher>>, node: Node, watcher: Watcher) => {
    const set = map.get(node);
    if (set?.delete(watcher) && !set.size) {
      map.delete(node);
    }
  };
  /** The shape and each node above it up to the root; none for a shape outside the root. */
  const chain = (shape: Element): Element[] => {
    const nodes: Element[] = [];
    if (root.contains(shape)) {
      for (let node: Element | null = shape; node; node = node === root ? null : node.parentElement) {
        nodes.push(node);
      }
    }
    return nodes;
  };
  const hasIntersection = typeof IntersectionObserver !== 'undefined';
  let intersection: IntersectionObserver | undefined;
  const run = (only?: Iterable<Watcher>) => {
    const pass = new RegionPass(viewport);
    // every read before the first write: a write of a region style between two reads would force a layout for each
    const writes: Array<() => void> = [];
    for (const w of only ?? watchers) {
      fresh.delete(w);
      writes.push(w.measure(pass));
    }
    for (const write of writes) {
      write();
    }
  };
  const runAll = () => run();
  // the pending pass of a scroll; the stop cancels it
  let frame: number | undefined;
  const onFrame = () => {
    frame = undefined;
    run();
  };
  // Only a scroll of the page or of an element around the stage (the stage too) moves the regions in the view: not a
  // scroll inside a card, the legend, a dialog or another panel. The browser can send some scroll events in one
  // frame: they run one pass.
  const onScroll = (e: Event) => {
    const t = e.target;
    if (t === document || t === window || (t instanceof Node && t.contains(viewport))) {
      frame ??= requestAnimationFrame(onFrame);
    }
  };
  let observer: MutationObserver | undefined;
  // a shape and each node above it; a node that a removed region left keeps its observation: its records hit no region
  const observeShape = (shape: Element) => {
    for (const node of chain(shape)) {
      observer?.observe(node, SHAPE_ATTRS);
    }
  };
  const onMutation = (all: MutationRecord[]) => {
    const records = relevant(all);
    if (!records.length) {
      return;
    }
    const hit = new Set<Watcher>();
    for (const target of new Set(records.map((r) => r.target))) {
      const below = under.get(target);
      if (below) {
        below.forEach((w) => hit.add(w));
      } else if (target.contains(viewport)) {
        // a node above the stage (its visibility, its clip): every region below it
        for (const w of watchers) {
          if (target.contains(w.shape)) {
            hit.add(w);
          }
        }
      }
    }
    if (hit.size) {
      run(hit);
    }
  };
  return {
    add(watcher) {
      const { shape } = watcher;
      watchers.add(watcher);
      fresh.add(watcher);
      link(byShape, shape, watcher);
      const nodes = chain(shape);
      nodes.forEach((node) => link(under, node, watcher));
      if (!seen.has(shape)) {
        seen.set(shape, !hasIntersection);
      }
      intersection?.observe(shape);
      nodes.forEach((node) => observer?.observe(node, SHAPE_ATTRS));
      return () => {
        watchers.delete(watcher);
        fresh.delete(watcher);
        unlink(byShape, shape, watcher);
        nodes.forEach((node) => unlink(under, node, watcher));
        // another region of the same shape keeps the observation and the state of the shape
        if (!byShape.has(shape)) {
          intersection?.unobserve(shape);
          seen.delete(shape);
        }
      };
    },
    run,
    runFresh() {
      if (fresh.size) {
        run([...fresh]);
      }
    },
    intersecting: (shape) => seen.get(shape) ?? !hasIntersection,
    start() {
      const mutations = new MutationObserver(onMutation);
      observer = mutations;
      observer.observe(root, SHAPE_ATTRS);
      for (const w of watchers) {
        observeShape(w.shape);
      }
      // Ancestor visibility and panel clipping can change without an SVG mutation.
      for (let node: Element | null = viewport; node; node = node.parentElement) {
        observer.observe(node, {
          attributes: true,
          attributeOldValue: true,
          attributeFilter: ['style', 'class', 'hidden'],
        });
      }
      const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(runAll);
      resize?.observe(viewport);
      intersection = hasIntersection
        ? new IntersectionObserver((entries) => {
            const hit = new Set<Watcher>();
            for (const entry of entries) {
              // an entry names its shape; an observer double that reports none counts for every shape
              const target = entry.target as Element | undefined;
              for (const w of target ? (byShape.get(target) ?? []) : watchers) {
                seen.set(w.shape, entry.isIntersecting);
                hit.add(w);
              }
            }
            run(hit);
          })
        : undefined;
      for (const shape of byShape.keys()) {
        intersection?.observe(shape);
      }
      document.addEventListener('visibilitychange', runAll);
      window.addEventListener('resize', runAll);
      window.addEventListener('scroll', onScroll, { capture: true, passive: true });
      return () => {
        mutations.disconnect();
        observer = undefined;
        resize?.disconnect();
        intersection?.disconnect();
        intersection = undefined;
        if (frame !== undefined) {
          cancelAnimationFrame(frame);
          frame = undefined;
        }
        document.removeEventListener('visibilitychange', runAll);
        window.removeEventListener('resize', runAll);
        window.removeEventListener('scroll', onScroll, { capture: true });
      };
    },
  };
}

/**
 * The watch of the stage, one per root and viewport; its observers run while the layer is mounted. The regions
 * register in their own layout effects, which run before these: one pass of the layer then reads them all at once
 * on the mount and on a new `revision` (the view settled, a new box), and reads the new regions of a new set of
 * charts (a refresh binds again, the regions that stay need no read).
 */
function useStageWatch(props: ChartLayerProps, plane: HTMLDivElement | undefined): StageWatch | undefined {
  const { root, viewport, revision, charts, cells } = props;
  // the object only holds the lists: the observers start in the effect below
  const watch = useMemo(() => (root && viewport ? createStageWatch(root, viewport) : undefined), [root, viewport]);
  useLayoutEffect(() => watch?.start(), [watch]);
  useLayoutEffect(() => {
    watch?.run();
  }, [watch, revision]);
  // the regions register once the plane exists
  useLayoutEffect(() => {
    watch?.runFresh();
  }, [watch, charts, cells, plane]);
  return watch;
}

const css = (m: Matrix) => `matrix(${m.a}, ${m.b}, ${m.c}, ${m.d}, ${m.e}, ${m.f})`;

/**
 * The last read of the plane: the size of the svg box and the part of the plane transform that does not depend on the
 * viewBox (`outer`, the plane transform times the inverse of the viewBox transform: the identity up to the rounding of
 * the engine, which it keeps, so a pan frame gives what a read of the screen CTM gives).
 */
interface Frame {
  width: number;
  height: number;
  align: string;
  outer: Matrix;
}

const ALIGN = /^\s*(none|x(Min|Mid|Max)Y(Min|Mid|Max))(?:\s+(meet|slice))?\s*$/;

/**
 * The viewBox transform of SVG 2 (the viewBox into a viewport of width × height, by `preserveAspectRatio`);
 * undefined for a value that it does not parse.
 */
function viewBoxTransform(vb: ViewBox, align: string, width: number, height: number): Matrix | undefined {
  const parsed = ALIGN.exec(align || 'xMidYMid meet');
  if (!parsed) {
    return undefined;
  }
  const [, mode, ax, ay, fit] = parsed;
  let sx = width / vb.w;
  let sy = height / vb.h;
  if (mode !== 'none') {
    sx = sy = fit === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
  }
  const shift = (pos: string | undefined, room: number) => (pos === 'Mid' ? room / 2 : pos === 'Max' ? room : 0);
  return {
    a: sx,
    b: 0,
    c: 0,
    d: sy,
    e: shift(ax, width - vb.w * sx) - vb.x * sx,
    f: shift(ay, height - vb.h * sy) - vb.y * sy,
  };
}

/** viewBox writes closer than this belong to one gesture (a drag, a wheel stream); the first of a gesture reads. */
const GESTURE_GAP_MS = 150;

const alignOf = (root: SVGSVGElement) => root.getAttribute('preserveAspectRatio') ?? '';
/** The viewBox that the browser applies; undefined for none (`readViewBox` would fall back to the svg size). */
const viewOf = (root: SVGSVGElement) => parseViewBox(root.getAttribute('viewBox'));

/**
 * The frame of a plane transform `m` read with the current viewBox in the svg box `box`. Undefined when `m` is not
 * the viewBox transform in the box (a padding or a border on the svg, a rotation or a scale on one axis): each pan
 * frame then reads the screen CTM, as a resize does.
 */
function frameOf(root: SVGSVGElement, m: Matrix, box: { width: number; height: number }): Frame | undefined {
  const vb = viewOf(root);
  const align = alignOf(root);
  const t = vb && viewBoxTransform(vb, align, box.width, box.height);
  if (!t || !usable(t)) {
    return undefined;
  }
  const outer = multiply(m, invert(t));
  const near = (v: number, to: number, tolerance: number) => Math.abs(v - to) <= tolerance;
  // a linear part off by 1e-4 or an offset off by a twentieth of a pixel: the model does not hold
  const plain =
    near(outer.a, 1, 1e-4) &&
    near(outer.b, 0, 1e-4) &&
    near(outer.c, 0, 1e-4) &&
    near(outer.d, 1, 1e-4) &&
    near(outer.e, 0, 0.05) &&
    near(outer.f, 0, 0.05);
  return plain ? { width: box.width, height: box.height, align, outer } : undefined;
}

/** The plane transform for the current viewBox from the last read; undefined when it needs a new read. */
function planeFor(root: SVGSVGElement, frame: Frame): Matrix | undefined {
  const vb = viewOf(root);
  const align = alignOf(root);
  const t = vb && align === frame.align ? viewBoxTransform(vb, align, frame.width, frame.height) : undefined;
  return t && usable(t) ? multiply(frame.outer, t) : undefined;
}

/**
 * The HTML plane of the regions: a box on the box of the svg in the stage (it clips the regions as the svg clips
 * its shapes) and, in it, a plane in root user units (its CSS transform is the screen CTM of the root). The regions
 * are HTML over the diagram, not a `foreignObject` in it: WebKit draws positioned HTML in a `foreignObject` (the
 * canvas of a sparkline) without the transforms of the svg, so it would stand at the wrong place and size. A pan or a
 * zoom writes only the transform of the plane; a region keeps its matrix in root user units.
 *
 * A pan or a zoom writes only the viewBox: the plane then follows from the last read (`Frame`) and the new viewBox,
 * with no layout read in the frame. Any other change (a size, an alignment, a resize, the first place) reads the boxes
 * and the screen CTM again.
 */
function useRegionPlane(root: SVGSVGElement | undefined, viewport: HTMLElement | null): HTMLDivElement | undefined {
  const [plane, setPlane] = useState<HTMLDivElement>();
  useLayoutEffect(() => {
    if (!root || !viewport) {
      return;
    }
    const clip = document.createElement('div');
    clip.setAttribute(CHART_LAYER_ATTR, '');
    Object.assign(clip.style, { position: 'absolute', overflow: 'hidden', pointerEvents: 'none', left: '0', top: '0' });
    const inner = document.createElement('div');
    Object.assign(inner.style, { position: 'absolute', left: '0', top: '0', width: '0', height: '0' });
    inner.style.transformOrigin = '0 0';
    clip.append(inner);
    // the stage is `position: relative` (its CSS): the clip box places itself in it
    viewport.append(clip);
    let frame: Frame | undefined;
    const written: Record<string, string> = {};
    const write = (el: HTMLElement, name: string, value: string) => {
      const key = `${el === clip ? 'clip' : 'plane'}.${name}`;
      if (written[key] !== value) {
        written[key] = value;
        el.style.setProperty(name, value);
      }
    };
    const place = () => {
      // every read before the first write: one layout
      const stage = viewport.getBoundingClientRect();
      const box = root.getBoundingClientRect();
      const screen = toMatrix(typeof root.getScreenCTM === 'function' ? root.getScreenCTM() : null);
      const left = box.left - stage.left - viewport.clientLeft + viewport.scrollLeft;
      const top = box.top - stage.top - viewport.clientTop + viewport.scrollTop;
      write(clip, 'left', `${left}px`);
      write(clip, 'top', `${top}px`);
      write(clip, 'width', `${box.width}px`);
      write(clip, 'height', `${box.height}px`);
      // root user units to the box of the clip; the identity where the engine has no screen CTM (jsdom)
      const m = screen ? { ...screen, e: screen.e - box.left, f: screen.f - box.top } : undefined;
      write(inner, 'transform', m ? css(m) : '');
      frame = m ? frameOf(root, m, box) : undefined;
    };
    let lastPan = -Infinity;
    const pan = () => {
      // the first frame of a gesture reads again: a change that no observer reports (a move of an ancestor) is
      // repaired before the frames that follow it use the frame
      const now = performance.now();
      const first = now - lastPan > GESTURE_GAP_MS;
      lastPan = now;
      const m = !first && frame && planeFor(root, frame);
      if (m) {
        write(inner, 'transform', css(m));
      } else {
        place();
      }
    };
    place();
    // a pan or a zoom writes the viewBox; a resize of the panel or a new view writes the size of the svg
    const attrs = new MutationObserver((records) =>
      records.every((r) => r.attributeName === 'viewBox') ? pan() : place()
    );
    attrs.observe(root, {
      attributes: true,
      attributeFilter: ['viewBox', 'width', 'height', 'style', 'preserveAspectRatio'],
    });
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place);
    resize?.observe(viewport);
    resize?.observe(root);
    window.addEventListener('resize', place);
    // the plane is DOM of the stage, made only here
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPlane(inner);
    return () => {
      attrs.disconnect();
      resize?.disconnect();
      window.removeEventListener('resize', place);
      clip.remove();
      setPlane(undefined);
    };
  }, [root, viewport]);
  return plane;
}

interface RegionGeometry {
  anchor: ChartAnchor;
  visible: boolean;
}

const sameGeometry = (a: RegionGeometry | undefined, b: RegionGeometry): boolean =>
  !!a &&
  a.visible === b.visible &&
  a.anchor.x === b.anchor.x &&
  a.anchor.y === b.anchor.y &&
  a.anchor.width === b.anchor.width &&
  a.anchor.height === b.anchor.height &&
  (['a', 'b', 'c', 'd', 'e', 'f'] as const).every((k) => a.anchor.matrix[k] === b.anchor.matrix[k]);

/**
 * The region of a cell: a `div` on the plane of the regions with the box of the shape and its matrix in root user
 * units, and whether the shape shows on the screen. `mark` and `id` name the region in the DOM (`data-dmap-chart`);
 * `data-dmap-cell` gives a pointer on the region the card of its cell.
 */
function useRegion(
  { root, viewport }: StageProps,
  plane: HTMLDivElement | undefined,
  watch: StageWatch | undefined,
  cell: CellEntry | undefined,
  mark: string,
  id: string
): { portal?: HTMLDivElement; geometry?: RegionGeometry } {
  const [portal, setPortal] = useState<HTMLDivElement>();
  const [geometry, setGeometry] = useState<RegionGeometry>();

  useLayoutEffect(() => {
    const shape = cell?.shape;
    const parent = shape?.parentElement as unknown as SVGGraphicsElement;
    if (!root || !cell || !shape || !parent || !viewport || !watch || !plane) {
      return;
    }
    const region = document.createElement('div');
    region.setAttribute(mark, id);
    region.setAttribute('data-dmap-cell', cell.meta.id);
    Object.assign(region.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      overflow: 'hidden',
      pointerEvents: 'none',
    });
    region.style.transformOrigin = '0 0';
    plane.append(region);
    const written: Record<string, string> = {};
    // The portal target is DOM of the stage and exists only after attachment.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPortal(region);
    // the reads of the region: its box, its matrix, and whether its shape shows on the screen
    const measure = (pass: RegionPass) => {
      const box = readChartAnchor(cell, parent);
      const matrix = box && toRoot(shape, root);
      const next =
        box && matrix
          ? { anchor: { ...box, matrix }, visible: watch.intersecting(shape) && pass.displayed(shape) }
          : undefined;
      // the writes, after the reads of every region of the pass
      return () => {
        if (!next) {
          setGeometry(undefined);
          return;
        }
        const { anchor } = next;
        const style = {
          width: `${anchor.width}px`,
          height: `${anchor.height}px`,
          transform: `${css(anchor.matrix)} translate(${anchor.x}px, ${anchor.y}px)`,
        };
        // the engine writes a style in its own form (translate(0px)): compare with what this region wrote last
        for (const [name, value] of Object.entries(style)) {
          if (written[name] !== value) {
            written[name] = value;
            region.style.setProperty(name, value);
          }
        }
        setGeometry((old) => (sameGeometry(old, next) ? old : next));
      };
    };
    // the first read comes with the pass of the layer, after every region registered
    const release = watch.add({ shape, measure });
    return () => {
      release();
      region.remove();
    };
  }, [root, cell, viewport, watch, plane, mark, id]);
  return { portal, geometry };
}

/**
 * The look of a region: the font of the theme over the background of the panel, or over the diagram with
 * `background: none`.
 */
function regionStyle(theme: GrafanaTheme2, width: number, height: number, clear: boolean): React.CSSProperties {
  return {
    width,
    height,
    overflow: 'hidden',
    fontSize: 12,
    fontFamily: theme.typography.fontFamily,
    lineHeight: 'normal',
    color: theme.colors.text.primary,
    background: clear ? 'transparent' : theme.colors.background.primary,
    position: 'relative',
  };
}

/** The body of a v4 region: the chart of its kind, or why it has no data (spec 3.6). */
function ChartBody({
  row,
  width,
  height,
  timeRange,
  stale,
  timeZone,
}: {
  timeZone?: string;
  row: CardRowV4;
  width: number;
  height: number;
  timeRange: TimeRange;
  stale: boolean;
}) {
  const theme = useTheme2();
  // the inputs of the charts keep their identity per row: the memoised views below draw again only for a new row
  const history = useMemo(
    () =>
      row.kind === 'history' && row.state === 'ready' && row.lines && row.domain
        ? {
            chart: { lines: row.lines, domain: row.domain },
            series: row.lines.map((l) => ({
              name: l.label,
              color: l.color,
              history: lineHistory(l),
              format: row.format,
              noData: l.noData,
            })),
          }
        : undefined,
    [row]
  );
  const directions = useMemo(
    () =>
      row.kind === 'updown' && row.state === 'ready' && row.directions
        ? row.directions.map((d) => ({ name: d.label, color: d.color, history: d.history }))
        : undefined,
    [row]
  );
  // no room for the title line and the hint line below it: the hint ends the title line
  const merged = stale === true && height < TWO_LINES;
  const hint = stale && !merged ? <StaleHint /> : null;
  const mirrorHeight = plotHeightOf(height, stale && !merged ? 2 : 1);
  if (row.kind === 'history' && history) {
    const more = row.more ? `+${row.more} more` : '';
    return (
      <ChartHover
        enabled
        series={history.series}
        timeRange={timeRange}
        timeZone={timeZone}
        width={width}
        label={row.title}
        more={row.more}
      >
        <SparklineView
          chart={history.chart}
          config={row.config}
          width={width}
          height={height}
          timeRange={timeRange}
          label={row.title}
          value={[row.text, more].filter(Boolean).join(' ')}
          stale={stale}
        />
      </ChartHover>
    );
  }
  if (row.kind === 'value' && row.display) {
    return (
      <>
        <ValueLine label={row.title} inlineHint={merged} />
        <BarGaugeView
          value={row.display}
          field={row.config ?? {}}
          width={width}
          height={Math.max(0, height - LINE_HEIGHT)}
          stale={stale && !merged}
        />
      </>
    );
  }
  if (row.kind === 'updown' && row.state === 'ready' && row.directions && row.domain && directions) {
    return (
      <>
        <ValueLine label={row.title} value={row.text} valueTestId="dmap-chart-value" inlineHint={merged} />
        {hint}
        {mirrorHeight === null ? null : (
          <ChartHover
            enabled
            series={directions}
            timeRange={timeRange}
            timeZone={timeZone}
            width={width}
            label={row.title}
          >
            <MirrorSparkline
              directions={row.directions}
              domain={row.domain}
              width={width}
              height={mirrorHeight}
              timeRange={timeRange}
              label={row.title}
            />
          </ChartHover>
        )}
      </>
    );
  }
  // missing data is grey, never the colour of a value
  return (
    <div role="status" style={{ color: theme.colors.text.secondary }}>
      {row.title}: {row.text}
    </div>
  );
}

/** A v4 chart region: the `chart` of the class of the cell, in the box of the cell (spec 3.9). */
function RegionV4({
  use,
  watch,
  plane,
  ...props
}: ChartLayerProps & { use: ChartUse; watch: StageWatch | undefined; plane: HTMLDivElement | undefined }) {
  const { cells, bound, ctx } = props;
  const theme = useTheme2();
  const { portal, geometry } = useRegion(props, plane, watch, cells.get(use.cellId), 'data-dmap-chart', use.cellId);
  // the chart builds on each bind (spec 3.2 step 11)
  const row = useMemo(() => chartRowV4(use, bound, ctx), [use, bound, ctx]);
  const deadline = row ? staleDeadline(row) : undefined;
  const now = useClock(deadline === undefined ? NO_DEADLINES : [deadline]);
  if (!row) {
    return null;
  }
  if (!geometry) {
    return (
      <span role="status" data-dmap-chart-error={use.cellId}>
        {row.title} needs a rectangle with a valid transform.
      </span>
    );
  }
  if (!portal || !geometry.visible) {
    return null;
  }
  const { width, height } = geometry.anchor;
  const stale = row.stale === true || (deadline !== undefined && isPast(deadline, now));
  return createPortal(
    <div
      data-testid="dmap-chart"
      aria-label={row.title}
      style={{
        ...regionStyle(theme, width, height, use.chart.background === 'none'),
        pointerEvents: props.interactive === false ? 'none' : 'auto',
      }}
    >
      <ChartBody
        row={row}
        width={width}
        height={height}
        timeRange={ctx.data.timeRange}
        timeZone={ctx.data.request?.timezone}
        stale={stale}
      />
    </div>,
    portal
  );
}

/**
 * The chart regions over the diagram: one for each chart use of the bind (spec 3.9). Memoised: a commit of the panel
 * that changes none of its props (a hover card, a legend highlight) draws no region again.
 */
export const ChartLayer = React.memo(function ChartLayer(props: ChartLayerProps) {
  const plane = useRegionPlane(props.root, props.viewport);
  const watch = useStageWatch(props, plane);
  return (
    <>
      {props.charts.map((use) => (
        <RegionV4 key={use.cellId} {...props} use={use} watch={watch} plane={plane} />
      ))}
    </>
  );
});
