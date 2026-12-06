import type { GrafanaTheme2 } from '@grafana/data';
import type { CellIndex, PatchMap } from '../types';
import { applyPatches, type Applied } from './applier';
import { refreshFocus } from './linkFocus';
import { renderLinkLabels, setLinkLabelScale, type StageRect, watchLinkLabelFonts } from './linkLabels';
import { renderOverlay } from './overlay';
import type { ViewBox } from './zoom';

export type { StageRect };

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

/** The DOM code that paints one stage root (ADR 0006): the one owner of the paint order of the stage. */
export interface StagePainter {
  /**
   * Paints the patches: the applier, then the overlay, then the value labels, then the copies of a focused link. The
   * labels come after the overlay because its arrow heads are obstacles of the labels, and the overlay stays below
   * the labels. The applier writes only the cells whose patch changed since the last paint of this root.
   */
  paint(patches: PatchMap, opts: PaintOptions): void;
  /**
   * The view box or the rendered size of the svg changed: the value labels hide below the minimum glyph size.
   * `rect` is the rendered size of the svg when the caller knows it; without it one rect is read.
   */
  viewChanged(rect?: StageRect): void;
  /**
   * Starts the font watch of the labels: a web font that loads late cuts the strokes under the labels again. The host
   * that paints the root connects it and disposes it; a second call does nothing.
   */
  connect(): void;
  /** Stops the font watch of the labels and forgets the applied state: the next painter of the root paints all. */
  dispose(): void;
}

interface RootPainter extends StagePainter {
  index: CellIndex;
}

const painters = new WeakMap<SVGSVGElement, RootPainter>();

/**
 * The painter of a stage root, one per root: the panel and the popup have different roots, so they never share an
 * applied state. A call with the index of a new stage paints that index from then on (the applier counts the state
 * of another index as empty). It watches the web fonts of the labels only from `connect` to `dispose`, so a painter
 * that only lays the root out (`viewChanged`) holds no listener.
 */
export function stagePainter(root: SVGSVGElement, index: CellIndex): StagePainter {
  const known = painters.get(root);
  if (known) {
    known.index = index;
    return known;
  }
  let applied: Applied | undefined;
  let stopFonts: (() => void) | undefined;
  const painter: RootPainter = {
    index,
    paint(patches, opts) {
      const { theme, osDark, linkWidth, bounds, interactive, xml, staleColor, editing } = opts;
      applied = applyPatches(painter.index, patches, applied, interactive, { theme, osDark, xml, staleColor, editing });
      renderOverlay(root, painter.index, patches, {
        theme,
        maxWidth: linkWidth.max,
        minWidth: linkWidth.min,
        staleColor,
      });
      renderLinkLabels(root, painter.index, patches, { theme, linkWidth, bounds });
      // the copies of a focused link show its new state
      refreshFocus(root, painter.index);
    },
    viewChanged(rect) {
      setLinkLabelScale(root, rect);
    },
    connect() {
      stopFonts ??= watchLinkLabelFonts(root);
    },
    dispose() {
      stopFonts?.();
      stopFonts = undefined;
      applied = undefined;
      if (painters.get(root) === painter) {
        painters.delete(root);
      }
    },
  };
  painters.set(root, painter);
  return painter;
}
