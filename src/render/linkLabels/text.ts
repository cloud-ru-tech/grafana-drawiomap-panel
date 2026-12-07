import { formattedValueToString, type GrafanaTheme2 } from '@grafana/data';
import type { LinkLabelMode } from '../../config/v4';
import type { CellIndex, HalfState, PatchMap } from '../../types';
import type { Point } from '../geometry';
import { drawnCentre, LINK_LABEL_GEOMETRY, type Placed } from '../labelPlacement';
import { pageColour } from '../linkFocus';
import { fmt } from '../overlay';
import type { LabelLayout, LabelRecord, Slot } from './types';

/* The texts of the labels: the text of a half, its slot, and the <text> elements that show it. */

export const LINK_LABEL_CLASS = 'dmap-link-label';
export const LINK_LABEL_LAYER_CLASS = 'dmap-link-labels';
const NS = 'http://www.w3.org/2000/svg';
/** a slot width rounds up to a multiple of this, so that a small change of a value keeps its slot */
export const SLOT_GRAIN = 4;
/** the widest text `percentText` produces: every percent label has this one slot */
const WIDEST_PERCENT = '>999%';
/** the fallback font family when the stage has no portograph link label */
const FALLBACK_FONT = 'sans-serif';
/** the most measured texts a layout keeps: live values give ever new texts, the memo must not grow for days */
const MAX_WIDTHS = 2000;

let stamp = 0;

/** The text of a half label (spec section 3): nothing for no data, an unbound half or an empty display. */
export function linkLabelText(state: HalfState, mode: LinkLabelMode): string | undefined {
  if (mode === 'none' || state.status !== 'ok') {
    return undefined;
  }
  if (mode === 'percent' && state.percentDisplay !== undefined) {
    return state.percentDisplay;
  }
  const text = formattedValueToString(state.display);
  return text === '' ? undefined : text;
}

/* ---------- the slots ---------- */

/** The labelled halves in placement order: cell id ascending, a2b before b2a. */
export function collectSlots(index: CellIndex, patches: PatchMap): Slot[] {
  const out: Slot[] = [];
  for (const [cellId, patch] of patches) {
    const link = patch.link;
    const mode = link?.labelMode;
    if (!link || !mode || mode === 'none' || !index.get(cellId)?.line) {
      continue;
    }
    for (const which of ['a2b', 'b2a'] as const) {
      const state = link[which];
      if (state) {
        out.push({ cellId, which, mode, state });
      }
    }
  }
  return out.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : a.which < b.which ? -1 : 1));
}

/** The slot of a text: one fixed slot for every percent, the text's own width on the grain for a reading. */
export function slotOf(layout: LabelLayout, slot: Slot, text: string | undefined): number | undefined {
  const percent = slot.state.status === 'ok' && slot.state.percentDisplay !== undefined;
  if (slot.mode === 'percent' && (text === undefined || percent)) {
    return grain(measure(layout, WIDEST_PERCENT));
  }
  return text === undefined ? undefined : grain(measure(layout, text));
}

const grain = (width: number) => Math.ceil(width / SLOT_GRAIN - 1e-9) * SLOT_GRAIN;

/**
 * The width of `text` by the hidden probe, memoised per string and font. jsdom has no measure and gets 0.6 em per
 * glyph; a browser that measures 0 (a panel without layout at this frame) gets the same estimate, not memoised.
 */
function measure(
  layout: LabelLayout,
  text: string,
  font: { family: string; size: number; weight?: string } = {
    family: layout.fontFamily,
    size: LINK_LABEL_GEOMETRY.fontSize,
  }
): number {
  const key = `${font.family}|${font.size}|${font.weight ?? ''}|${text}`;
  const known = layout.widths.get(key);
  if (known !== undefined) {
    return known;
  }
  const probe = layout.probe;
  probe.setAttribute('font-family', font.family);
  probe.setAttribute('font-size', String(font.size));
  if (font.weight) {
    probe.setAttribute('font-weight', font.weight);
  } else {
    probe.removeAttribute('font-weight');
  }
  probe.textContent = text;
  const canMeasure = typeof probe.getComputedTextLength === 'function';
  const measured = canMeasure ? probe.getComputedTextLength() : 0;
  const estimate = 0.6 * font.size * text.length;
  if (measured > 0 || !canMeasure) {
    if (layout.widths.size >= MAX_WIDTHS) {
      layout.widths.clear();
    }
    layout.widths.set(key, measured > 0 ? measured : estimate);
  }
  return measured > 0 ? measured : estimate;
}

/** The font of the first portograph link label in the stage, else the fallback font. */
export function stageFont(root: SVGSVGElement): string {
  const text = root.querySelector('g[data-cell-id^="pg-linkLabel"] text');
  const family =
    text?.closest('[font-family]')?.getAttribute('font-family') ?? (text as SVGElement | null)?.style.fontFamily;
  return family || FALLBACK_FONT;
}

/* ---------- the layer and its elements ---------- */

export function createLayer(root: SVGSVGElement): SVGGElement {
  const layer = document.createElementNS(NS, 'g');
  layer.setAttribute('class', LINK_LABEL_LAYER_CLASS);
  root.appendChild(layer);
  return layer;
}

export function createProbe(layer: SVGGElement): SVGTextElement {
  const probe = document.createElementNS(NS, 'text');
  probe.setAttribute('class', 'dmap-link-label-probe');
  probe.setAttribute('visibility', 'hidden');
  probe.setAttribute('pointer-events', 'none');
  probe.setAttribute('aria-hidden', 'true');
  layer.appendChild(probe);
  return probe;
}

/**
 * The halo colour: the computed `background-color` of the root svg (draw.io writes the page background there; the
 * browser has resolved `light-dark()` with the colour scheme of the panel), else the canvas colour of the theme when
 * the root has none (transparent) or it cannot be read. One colour per pass: never a guess from the shapes below.
 */
export function haloColour(root: SVGSVGElement, theme: GrafanaTheme2): string {
  return pageColour(root) ?? theme.colors.background.canvas;
}

export function paint(rec: LabelRecord, theme: GrafanaTheme2, halo: string): void {
  rec.el?.setAttribute('fill', theme.colors.text.primary);
  rec.el?.setAttribute('stroke', halo);
}

export function ensureElement(layout: LabelLayout, rec: LabelRecord): SVGTextElement {
  if (rec.el) {
    return rec.el;
  }
  const el = document.createElementNS(NS, 'text');
  el.setAttribute('class', LINK_LABEL_CLASS);
  el.setAttribute('data-dmap-cell', rec.cellId);
  el.setAttribute('data-dmap-half', rec.which);
  el.setAttribute('data-dmap-mode', rec.mode);
  el.setAttribute('pointer-events', 'visiblePainted');
  el.setAttribute('text-anchor', 'middle');
  el.setAttribute('dominant-baseline', 'central');
  el.setAttribute('font-size', String(LINK_LABEL_GEOMETRY.fontSize));
  el.setAttribute('font-family', layout.fontFamily);
  el.setAttribute('stroke-width', String(2 * LINK_LABEL_GEOMETRY.halo));
  el.setAttribute('paint-order', 'stroke');
  el.setAttribute('stroke-linejoin', 'round');
  el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('text-rendering', 'geometricPrecision');
  layout.layer.appendChild(el);
  rec.el = el;
  paint(rec, layout.theme, layout.halo);
  return el;
}

const SIDE_NAMES = {
  '0': 'line',
  '1': 'top',
  '-1': 'bottom',
  '2': 'top-wide',
  '-2': 'bottom-wide',
  '3': 'top-head',
  '-3': 'bottom-head',
  '4': 'top-head-wide',
  '-4': 'bottom-head-wide',
} as const;
export function position(layout: LabelLayout, rec: LabelRecord, placed: Placed): void {
  const el = ensureElement(layout, rec);
  el.setAttribute('data-dmap-side', SIDE_NAMES[placed.side]);
  el.setAttribute('data-dmap-placed-at', String(++stamp));
  draw(rec, placed);
}

/** Writes the geometry of a placed label: the text at the drawn stroke. The cut in the stroke is `syncCuts`. */
export function draw(rec: LabelRecord, placed: Placed): void {
  const el = rec.el;
  if (!el) {
    return;
  }
  const at = drawnCentre(placed, rec.drawn, rec.head);
  const x = fmt(at.x);
  const y = fmt(at.y);
  el.setAttribute('x', x);
  el.setAttribute('y', y);
  el.setAttribute('transform', turnOf(placed.degrees, at));
}

const turnOf = (degrees: number, at: Point) => `rotate(${fmt(degrees)} ${fmt(at.x)} ${fmt(at.y)})`;

/** Shows `text` in the element, or hides the element (its slot stays reserved) when there is none. */
export function showText(rec: LabelRecord, text: string | undefined): void {
  const el = rec.el;
  if (!el) {
    return;
  }
  if (text === undefined || rec.retry) {
    el.setAttribute('visibility', 'hidden');
    return;
  }
  if (el.textContent !== text) {
    el.textContent = text;
  }
  el.removeAttribute('visibility');
}
