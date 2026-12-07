import type { GrafanaTheme2 } from '@grafana/data';
import type { LinkLabelMode } from '../../config/v4';
import type { CellIndex, HalfState } from '../../types';
import type { Matrix } from '../geometry';
import type { LabelSide, Obstacle, ObstacleIndex, Placed, Placement, Rect } from '../labelPlacement';
import type { Half, Leg } from './legs';

/* The state of the label layer of one stage, shared by the modules of the layer, and the placement of a label. */

export interface LinkLabelOptions {
  theme: GrafanaTheme2;
  linkWidth: { min: number; max: number };
  /** the bounds of the diagram (the base view box of the stage); the live view box of the root when absent */
  bounds?: { x: number; y: number; w: number; h: number };
}
export interface LinkLabelCounts {
  placed: number;
  dropped: number;
  moved: number;
}

/** The rendered size of the root svg, when the caller knows it: `viewScaleOf` then reads no layout. */
export type StageRect = { width: number; height: number };

export type LabelMode = Exclude<LinkLabelMode, 'none'>;

/**
 * Where a label stands: `none` before a placement or when its edge has no geometry or its half no slot, `placed`
 * with its spot, `dropped` when the placement found no spot.
 */
export type LabelPlacement =
  | { kind: 'none' }
  | { kind: 'placed'; at: Placed }
  | { kind: 'dropped'; reason: Exclude<Placement, Placed>['dropped'] };

/** The one `none` value: a refresh tells a change of the placement by its identity. */
export const UNPLACED: LabelPlacement = { kind: 'none' };

/** The record of a placement result: a new object for each result. */
export const placementOf = (p: Placement): LabelPlacement =>
  'centre' in p ? { kind: 'placed', at: p } : { kind: 'dropped', reason: p.dropped };

/** The spot of a placed label, else undefined. */
export const placedOf = (rec: LabelRecord): Placed | undefined =>
  rec.placement.kind === 'placed' ? rec.placement.at : undefined;

export interface Slot {
  cellId: string;
  which: Half;
  mode: LabelMode;
  state: HalfState;
}
export interface LabelRecord {
  cellId: string;
  which: Half;
  mode: LabelMode;
  /** the leg without its size; undefined when the edge has no usable geometry */
  leg?: Leg;
  /** the slot width without the halo; undefined until the half has shown a text */
  slot?: number;
  el?: SVGTextElement;
  placement: LabelPlacement;
  /** the side of the last spot the label held; a dropped half keeps it with its reserved box */
  side?: LabelSide;
  /** the drawn stroke width of the half in root units (`HalfState.width` as the overlay draws it) */
  drawn: number;
  /** the base of the drawn arrow head of the half in root units: a label beside the heads (±3) stands beyond it */
  head: number;
  /** the box the label holds in the grid */
  obstacle?: Obstacle;
  /** an isolated re-placement found no spot: the label is hidden and tries again on the next call */
  retry: boolean;
}
export interface LabelLayout {
  key: string;
  index: CellIndex;
  layer: SVGGElement;
  probe: SVGTextElement;
  fontFamily: string;
  theme: GrafanaTheme2;
  /** the halo colour of this pass: the computed background of the root, else the canvas colour of the theme */
  halo: string;
  /** the halo was read on a root in the document: a refresh with the same theme reads it again only when not */
  haloRead: boolean;
  grid: ObstacleIndex;
  widths: Map<string, number>;
  records: Map<string, LabelRecord>;
  /** `linkWidth.max` of the placement: the widest stroke, in the units of the edge */
  max: number;
  min: number;
  /** the bounds of the diagram in root units */
  bounds: Rect;
  /** the halves that carry a cut, with their cell: the next sync takes the cut off one that is no longer wanted */
  cuts: Map<SVGElement, string>;
  /** the matrix of an overlay group into root units, read once per layout: a pan or a zoom does not change it */
  spaces: Map<Element, Matrix | undefined>;
  /**
   * the next sync reads every link: a new placement, a flip of the layer, a font, a rebuilt overlay (a theme changes
   * the colours only, not a cut)
   */
  allCutsStale: boolean;
  /**
   * the links with a change since the last sync that can move a cut: a text, a slot, a drawn width, a place; and the
   * links whose text box could not be read (their cut uses the slot until a read succeeds)
   */
  dirtyCuts: Set<string>;
  /** the links with a text on the stroke at the last sync: a link that comes onto that list is read */
  cutCells: Set<string>;
}
