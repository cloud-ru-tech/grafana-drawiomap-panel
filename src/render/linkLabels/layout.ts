import type { GrafanaTheme2 } from '@grafana/data';
import type { CellIndex, HalfState, PatchMap } from '../../types';
import {
  boundsOf,
  labelsVisible,
  LABEL_SIDES,
  LINK_LABEL_GEOMETRY,
  NEAR_SIDES,
  obstacleIndex,
  placeAgain,
  placeHalfLabel,
  placeLinkLabels,
  type LabelSide,
  type LegInput,
  type Placed,
  type Placement,
  type Rect,
} from '../labelPlacement';
import { FOCUS_LAYER, redrawFocus } from '../linkFocus';
import { drawnWidth, headSize, linkGeometryKey } from '../overlay';
import { screenCtm } from '../paintedBox';
import { readViewBox, viewScaleOf } from '../zoom';
import { dropCuts, syncCuts } from './cuts';
import { edgeLegs, halvesOf, type EdgeLegs, type Leg } from './legs';
import { stageObstacles } from './obstacles';
import {
  collectSlots,
  createLayer,
  createProbe,
  draw,
  ensureElement,
  haloColour,
  linkLabelText,
  LINK_LABEL_LAYER_CLASS,
  paint,
  position,
  showText,
  SLOT_GRAIN,
  slotOf,
  stageFont,
} from './text';
import {
  placedOf,
  placementOf,
  UNPLACED,
  type LabelLayout,
  type LabelRecord,
  type LinkLabelCounts,
  type LinkLabelOptions,
  type Slot,
  type StageRect,
} from './types';

/* The placement of the labels of one stage, the refresh of their texts, the scale of the layer and the fonts. */

const layouts = new WeakMap<SVGSVGElement, LabelLayout>();

/**
 * Builds or updates the label layer. A call with a new stage, a new set of patched cells or labelled halves, a new
 * `linkWidth.max` or a new font places everything; any other call changes the texts and the hidden state, and
 * places again only a label whose slot changed. Returns the counts for the tests and the debug log.
 */
export function renderLinkLabels(
  root: SVGSVGElement,
  index: CellIndex,
  patches: PatchMap,
  opts: LinkLabelOptions
): LinkLabelCounts {
  const slots = collectSlots(index, patches);
  let layout = layouts.get(root);
  if (!slots.length) {
    if (layout) {
      layout.layer.remove();
      layouts.delete(root);
    }
    dropCuts(root);
    return { placed: 0, dropped: 0, moved: 0 };
  }
  // the font of the stage, read once per stage: an index is built with its svg, and nothing writes the font of a
  // portograph link label (a search of the whole svg when the stage has none)
  const fontFamily =
    layout && layout.index === index && layout.layer.parentNode === root ? layout.fontFamily : stageFont(root);
  // the obstacles depend on every patched cell (its arrows, its stroke, the split of its halves)
  const patched = Array.from(patches.keys())
    .sort()
    .map((id) => `${id}:${linkGeometryKey(patches.get(id)?.link)}`);
  const key = [
    slots.map((s) => `${s.cellId}:${s.which}:${s.mode}`).join('\n'),
    patched.join('\n'),
    opts.linkWidth.max,
    opts.linkWidth.min,
    fontFamily,
  ].join('|');
  const started = typeof performance === 'undefined' ? 0 : performance.now();
  let moved = 0;
  if (!layout || layout.key !== key || layout.index !== index || layout.layer.parentNode !== root) {
    layout = fullPlacement(root, index, patches, slots, opts, key, fontFamily, layout);
    layouts.set(root, layout);
    applyScale(root);
  } else {
    moved = refresh(layout, slots, opts.theme, root);
  }
  // the labels go last, under the focus layer of a hovered link only (linkFocus)
  const last = root.lastElementChild;
  const focus = last?.classList.contains(FOCUS_LAYER) ? last : null;
  if ((focus ? focus.previousElementSibling : last) !== layout.layer) {
    root.insertBefore(layout.layer, focus);
  }
  let placed = 0;
  let dropped = 0;
  for (const rec of layout.records.values()) {
    if (rec.placement.kind === 'placed') {
      placed++;
    } else if (rec.placement.kind === 'dropped') {
      dropped++;
    }
  }
  // the cuts follow the texts on the strokes: a pass that changed none of them (and whose cut halves are still in the
  // DOM: an overlay that was built again has none) writes none
  if ([...layout.cuts.keys()].some((el) => !el.isConnected)) {
    layout.allCutsStale = true;
  }
  if (layout.allCutsStale || layout.dirtyCuts.size) {
    syncCuts(root, layout);
  }
  layout.layer.setAttribute('data-dmap-labels-placed', String(placed));
  layout.layer.setAttribute('data-dmap-labels-dropped', String(dropped));
  if (debugEnabled()) {
    const ms = (typeof performance === 'undefined' ? 0 : performance.now()) - started;
    // the linter allows no console.debug; the flag `localStorage.dmapDebug` keeps it quiet by default
    console.info(`dmap link labels: ${placed} placed, ${dropped} dropped, ${moved} moved, ${ms.toFixed(1)} ms`);
  }
  return { placed, dropped, moved };
}

/* ---------- the scale and the fonts ---------- */

/** Writes the visibility of the layer for the current scale; true when it flipped. */
function applyScale(root: SVGSVGElement, rect?: StageRect): { layer?: Element; flipped: boolean } {
  const layer = Array.from(root.children).find((c) => c.classList.contains(LINK_LABEL_LAYER_CLASS));
  if (!layer) {
    return { flipped: false };
  }
  const hidden = !labelsVisible(viewScaleOf(root, rect));
  const flipped = hidden !== (layer.getAttribute('visibility') === 'hidden');
  if (hidden) {
    layer.setAttribute('visibility', 'hidden');
  } else {
    layer.removeAttribute('visibility');
  }
  return { layer, flipped };
}

/**
 * Hides the layer when a glyph would be smaller than the minimum on-screen size, shows it otherwise (spec section
 * 6). One attribute on a pan or a zoom, and one rect read unless the caller passes the rendered size of the svg
 * (`rect`: the zoom effects keep it from a `ResizeObserver`, so a pointer move forces no layout); the cuts in the
 * strokes change only when the layer flips (a pan or a zoom changes nothing in the local space of the overlay). The
 * zoom effects call it after `applyLayout`.
 */
export function setLinkLabelScale(root: SVGSVGElement, rect?: StageRect): void {
  const { flipped } = applyScale(root, rect);
  const layout = layouts.get(root);
  if (flipped && layout) {
    layout.allCutsStale = true;
    syncCuts(root, layout);
  }
}

/**
 * Cuts the strokes again when a web font finishes loading: the cut follows the painted box of the text (`getBBox`),
 * and the glyphs of a late font are wider than those of the first render. Only the cuts change. The placement uses
 * the slot, which is an estimate from the font size and not a measure, so a font does not move any label. Runs once
 * for `document.fonts.ready` and after each 'loadingdone'. A host without `document.fonts` does nothing. Returns the
 * cleanup for the unmount.
 */
export function watchLinkLabelFonts(root: SVGSVGElement): () => void {
  const fonts = typeof document === 'undefined' ? undefined : (document.fonts as FontFaceSet | undefined);
  if (!fonts) {
    return () => {};
  }
  let live = true;
  const resync = () => {
    const layout = layouts.get(root);
    if (live && layout && layout.layer.parentNode === root) {
      // the glyphs of every label can change: every cut is read again
      layout.allCutsStale = true;
      syncCuts(root, layout);
      // the copies of a focus show the cuts too
      redrawFocus(root);
    }
  };
  fonts.addEventListener?.('loadingdone', resync);
  fonts.ready?.then(resync, () => {});
  return () => {
    live = false;
    fonts.removeEventListener?.('loadingdone', resync);
  };
}

/* ---------- the placement ---------- */

/** Places one label with its current slot; a placed label takes its box in the grid. Returns its spot. */
function tryPlace(layout: LabelLayout, rec: LabelRecord): Placed | undefined {
  const leg = inputOf(rec, layout.bounds);
  if (!leg) {
    rec.placement = UNPLACED;
    rec.obstacle = undefined;
    return undefined;
  }
  // an isolated re-placement tries first the near place the other half of the link holds (or held before it
  // dropped); a place away from the stroke is the mate's own, it does not pull this half away from its link
  const mate = layout.records.get(`${rec.cellId}:${rec.which === 'a2b' ? 'b2a' : 'a2b'}`)?.side;
  const sides: readonly LabelSide[] =
    mate === undefined || !NEAR_SIDES.includes(mate)
      ? LABEL_SIDES
      : [mate, ...LABEL_SIDES.filter((side) => side !== mate)];
  return hold(layout, rec, placeHalfLabel(leg, rec.cellId, layout.grid, sides, true));
}

/** The leg of a record with its slot size; undefined when the edge has no geometry or the half has no slot yet. */
function inputOf(rec: LabelRecord, bounds: Rect): LegInput | undefined {
  if (!rec.leg || rec.slot === undefined) {
    return undefined;
  }
  return { ...rec.leg, bounds, size: { width: rec.slot, height: LINK_LABEL_GEOMETRY.fontSize * 1.25 } };
}

/** Stores the placement of a record; a placed label takes its box in the grid. Returns its spot. */
function hold(layout: LabelLayout, rec: LabelRecord, placement: Placement): Placed | undefined {
  rec.placement = placementOf(placement);
  if ('centre' in placement) {
    rec.side = placement.side;
    rec.obstacle = { kind: 'rect', rect: boundsOf(placement.box), clearance: 0 };
    layout.grid.add(rec.obstacle);
    return placement;
  }
  rec.obstacle = undefined;
  return undefined;
}

/** The bounds of the diagram: the base view box of the stage, else the view box of the root. */
function boundsOfStage(root: SVGSVGElement, base: LinkLabelOptions['bounds']): Rect {
  const vb = base ?? readViewBox(root);
  return { x: vb.x, y: vb.y, width: vb.w, height: vb.h };
}

function fullPlacement(
  root: SVGSVGElement,
  index: CellIndex,
  patches: PatchMap,
  slots: Slot[],
  opts: LinkLabelOptions,
  key: string,
  fontFamily: string,
  previous: LabelLayout | undefined
): LabelLayout {
  const layer = previous?.layer.parentNode === root ? previous.layer : createLayer(root);
  layer.replaceChildren();
  const layout: LabelLayout = {
    key,
    index,
    layer,
    probe: createProbe(layer),
    fontFamily,
    theme: opts.theme,
    halo: haloColour(root, opts.theme),
    haloRead: root.isConnected,
    grid: obstacleIndex([]),
    widths: new Map(),
    records: new Map(),
    max: opts.linkWidth.max,
    min: opts.linkWidth.min,
    bounds: boundsOfStage(root, opts.bounds),
    // the cuts of the last layout stay on their halves until the sync below takes them off
    cuts: previous?.cuts ?? new Map(),
    spaces: new Map(),
    allCutsStale: true,
    dirtyCuts: new Set(),
    cutCells: new Set(),
  };
  // the screen matrix of the root, once for the whole placement
  const rootCtm = screenCtm(root);
  // the legs of every labelled edge first: their pieces are the stroke obstacles of those edges
  const legs = new Map<string, EdgeLegs>();
  for (const slot of slots) {
    if (!legs.has(slot.cellId)) {
      legs.set(
        slot.cellId,
        edgeLegs(
          index.get(slot.cellId)!,
          root,
          opts.linkWidth.max,
          halvesOf(patches, slot.cellId),
          opts.linkWidth.min,
          patches.get(slot.cellId)?.link?.arrow,
          rootCtm
        )
      );
    }
  }
  layout.grid = obstacleIndex(stageObstacles(root, index, patches, opts.linkWidth.max, legs, rootCtm));
  const texts: Array<string | undefined> = [];
  for (const slot of slots) {
    const text = linkLabelText(slot.state, slot.mode);
    texts.push(text);
    const rec: LabelRecord = {
      cellId: slot.cellId,
      which: slot.which,
      mode: slot.mode,
      leg: legs.get(slot.cellId)?.[slot.which],
      slot: slotOf(layout, slot, text),
      placement: UNPLACED,
      ...drawnOf(layout, legs.get(slot.cellId)?.[slot.which], slot.state),
      retry: false,
    };
    layout.records.set(`${slot.cellId}:${slot.which}`, rec);
  }
  // the two halves of a link are placed together: both on one side when a side holds both
  const done = new Set<LabelRecord>();
  slots.forEach((slot, i) => {
    const rec = layout.records.get(`${slot.cellId}:${slot.which}`)!;
    if (!done.has(rec)) {
      const mate = layout.records.get(`${slot.cellId}:${slot.which === 'a2b' ? 'b2a' : 'a2b'}`);
      const [a, b] = slot.which === 'a2b' ? [rec, mate] : [mate, rec];
      const legA = a && inputOf(a, layout.bounds);
      const legB = b && inputOf(b, layout.bounds);
      if (a && b && legA && legB && !done.has(mate!)) {
        const [pa, pb] = placeLinkLabels(legA, legB, rec.cellId, layout.grid);
        hold(layout, a, pa);
        hold(layout, b, pb);
        done.add(a).add(b);
      } else {
        tryPlace(layout, rec);
        done.add(rec);
      }
    }
    const placed = placedOf(rec);
    if (placed) {
      position(layout, rec, placed);
    }
    showText(rec, texts[i]);
  });
  return layout;
}

/**
 * The drawn stroke width of a half and the base of its drawn head, in root units: the sizes in the units of the edge,
 * converted as the widest stroke is.
 */
function drawnOf(layout: LabelLayout, leg: Leg | undefined, state: HalfState): { drawn: number; head: number } {
  // the width as the overlay draws it, between linkWidth.min and linkWidth.max: the reservation holds those only
  const width = drawnWidth(state.width, { min: layout.min, max: layout.max });
  const toRootUnits = (v: number) => (leg && layout.max > 0 ? (v * leg.strokeRoot) / layout.max : v);
  return { drawn: toRootUnits(width), head: toRootUnits(headSize(width, layout.max, leg?.arrow ?? 'point').base) };
}

/**
 * The label keeps its spot with its new slot when the box of that slot fits there (`placeAgain`): the grid then holds
 * the new box. False when it does not fit; the grid is as before and the caller places the label again.
 */
function keepSpot(layout: LabelLayout, rec: LabelRecord, placed: Placed): boolean {
  const leg = inputOf(rec, layout.bounds);
  const old = rec.obstacle;
  if (!leg || !old) {
    return false;
  }
  layout.grid.remove(old);
  const again = placeAgain(leg, rec.cellId, layout.grid, placed);
  if (again) {
    hold(layout, rec, again);
    return true;
  }
  layout.grid.add(old);
  return false;
}

/* ---------- the refresh ---------- */

/** A placed label that stands on its stroke: its text, slot, width and place set the cut. */
const onStroke = (rec: LabelRecord) => placedOf(rec)?.side === 0;

/** A label whose element shows its text (`showText`): a hidden one cuts no stroke. */
const shown = (rec: LabelRecord) => !!rec.el && rec.el.getAttribute('visibility') !== 'hidden';

/**
 * A call with the same key: the texts, the hidden state, the theme, and per changed slot the same spot when the slot
 * changed by one grain and the new box fits there, else an isolated re-placement.
 */
function refresh(layout: LabelLayout, slots: Slot[], theme: GrafanaTheme2, root: SVGSVGElement): number {
  let moved = 0;
  // the halo follows the theme (the colour scheme of the panel) and the stage: a refresh with the same theme reads no
  // computed style, unless the last read was on a root out of the document
  if (layout.theme !== theme || !layout.haloRead) {
    const halo = haloColour(root, theme);
    layout.haloRead = root.isConnected;
    if (layout.theme !== theme || layout.halo !== halo) {
      layout.theme = theme;
      layout.halo = halo;
      for (const rec of layout.records.values()) {
        paint(rec, theme, halo);
      }
    }
  }
  for (const slot of slots) {
    const rec = layout.records.get(`${slot.cellId}:${slot.which}`)!;
    const text = linkLabelText(slot.state, slot.mode);
    const before = {
      onStroke: onStroke(rec),
      placement: rec.placement,
      retry: rec.retry,
      text: rec.el?.textContent,
      shown: shown(rec),
    };
    let changed = false;
    // a changed load changes the drawn width and head: the text moves across the link, on the same side and place
    // along it
    const { drawn, head } = drawnOf(layout, rec.leg, slot.state);
    if (drawn !== rec.drawn || head !== rec.head) {
      rec.drawn = drawn;
      rec.head = head;
      changed = true;
      // the points of the half change: the cut of a text on the other half of a link with a cut can lie on it too
      if (layout.cutCells.has(rec.cellId)) {
        layout.dirtyCuts.add(rec.cellId);
      }
      const placed = placedOf(rec);
      if (placed) {
        draw(rec, placed);
      }
    }
    const width = slotOf(layout, slot, text);
    const slotChanged = width !== undefined && width !== rec.slot;
    let kept = false;
    if (slotChanged) {
      const held = rec.slot;
      rec.slot = width;
      changed = true;
      // hysteresis: a label that holds a spot keeps it when its slot changes by one grain and its box at the new slot
      // still fits there (a value that goes from two digits to three and back does not move it); a slot that changes
      // by two grains or more goes over the whole ladder again, so a long value that goes away gives the preferred
      // spot back
      const placed = rec.retry ? undefined : placedOf(rec);
      if (placed && held !== undefined && Math.abs(width - held) <= SLOT_GRAIN) {
        kept = keepSpot(layout, rec, placed);
      }
    }
    // a changed slot is placed again also while the label is hidden: a stale reservation must never survive
    if ((slotChanged && !kept) || (rec.retry && text !== undefined)) {
      // the label held a box (placed, or hidden with its reserved box): a new spot is a move
      const old = rec.obstacle;
      if (old) {
        layout.grid.remove(old);
      }
      const placed = tryPlace(layout, rec);
      if (placed) {
        const el = ensureElement(layout, rec);
        position(layout, rec, placed);
        el.removeAttribute('data-dmap-dropped');
        rec.retry = false;
        if (old) {
          moved++;
        }
      } else {
        // no spot: the label hides, keeps its old box as its reserved slot, and tries again on the next call
        if (old) {
          layout.grid.add(old);
          rec.obstacle = old;
        }
        rec.retry = true;
        rec.el?.setAttribute(
          'data-dmap-dropped',
          rec.placement.kind === 'dropped' ? rec.placement.reason : 'no-free-spot'
        );
      }
    }
    showText(rec, text);
    // the cut of a stroke follows the text on it: a change of a label on a stroke, a label that came onto one or
    // left it, and a label that hid or came back (a zero load and no data draw at the same width) move a cut
    if (
      changed ||
      rec.placement !== before.placement ||
      rec.retry !== before.retry ||
      shown(rec) !== before.shown ||
      (rec.el?.textContent ?? undefined) !== (before.text ?? undefined)
    ) {
      if (before.onStroke || onStroke(rec)) {
        layout.dirtyCuts.add(rec.cellId);
      }
    }
  }
  return moved;
}

function debugEnabled(): boolean {
  try {
    return !!window.localStorage?.getItem('dmapDebug');
  } catch {
    return false;
  }
}
