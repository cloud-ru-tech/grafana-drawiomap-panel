import type { GrafanaTheme2 } from '@grafana/data';
import type { CellIndex, PatchMap } from '../types';
import { applyPatches, type Applied } from './applier';
import { refreshFocus } from './linkFocus';
import { renderLinkLabels } from './linkLabels';
import { renderOverlay } from './overlay';
import type { ViewBox } from './zoom';

export interface PaintOptions {
  theme: GrafanaTheme2;
  /** The current diagram XML for accessible link titles. */
  xml?: string;
  /** The OS prefers a dark colour scheme: an input of the applier's colour scheme. */
  osDark: boolean;
  /** The link width range of the panel: the value labels keep `linkWidth.max / 2` clear of the strokes. */
  linkWidth: { min: number; max: number };
  /** The base view box of the stage. */
  bounds?: ViewBox;
  /** Only these cells become buttons. Without it every patched cell is one (the popup stage). */
  interactive?: Set<string>;
  /** The resolved **Stale colour** of the panel; the palette orange when absent. */
  staleColor?: string;
  /** True in panel edit: setup reasons show on cell `aria-label` and `data-dmap-reason`. */
  editing?: boolean;
}

/**
 * Paints the patches into one stage root: the applier, then the overlay, then the value labels. The labels come
 * after the overlay because its arrow heads are obstacles of the labels. Returns what the applier applied now: the
 * caller keeps it for the next call on the same root.
 */
export function paintStage(
  root: SVGSVGElement,
  index: CellIndex,
  patches: PatchMap,
  previous: Applied | undefined,
  opts: PaintOptions
): Applied {
  const { theme, osDark, linkWidth, bounds, interactive, xml, staleColor, editing } = opts;
  const applied = applyPatches(index, patches, previous, interactive, { theme, osDark, xml, staleColor, editing });
  renderOverlay(root, index, patches, { theme, maxWidth: linkWidth.max, minWidth: linkWidth.min, staleColor });
  renderLinkLabels(root, index, patches, { theme, linkWidth, bounds });
  // the copies of a focused link show its new state
  refreshFocus(root, index);
  return applied;
}
