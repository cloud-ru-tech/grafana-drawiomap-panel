import { useEffect, useLayoutEffect } from 'react';
import { type PaintOptions, stagePainter } from '../render/paintStage';
import type { PatchMap } from '../types';
import { useOsDark } from '../visuals/useOsDark';
import type { Stage } from './useStage';

/**
 * The event that the root gets after each paint. A paint can change the box of a cell (a stroke width, a label), and
 * the cell places (`useCellPlaces`) measure again on it. It does not bubble.
 */
export const PAINTED_EVENT = 'dmap-painted';

/** The paint inputs that the caller gives. The hook adds the OS preference and the stage bounds. */
export type StagePaintOptions = Pick<
  PaintOptions,
  'theme' | 'linkWidth' | 'interactive' | 'xml' | 'staleColor' | 'editing'
>;

/**
 * Paints the patches into the stage once per frame through the painter of its root (`stagePainter`) and keeps the
 * paint current: the React timing of the painter. The root colour scheme follows the Grafana theme. The OS preference
 * is an input of the applier's colour scheme: a change of it writes every cell again. The painter cuts the strokes
 * under the labels again when a web font loads late, until the stage goes away. The panel and the popup stage have
 * different roots, so they never share an applied state.
 */
export function useStagePaint(stage: Stage, patches: PatchMap, options: StagePaintOptions): void {
  const { theme, interactive, xml, staleColor, editing } = options;

  // draw.io writes color-scheme: light dark on the root, so light-dark() colours follow the OS preference. Override
  // it with the Grafana theme. The effect sets it on the root object itself: the editor attaches a new root to the
  // container after this effect, so a lookup in the container would find the old one.
  const isDark = theme.isDark;
  useLayoutEffect(() => {
    stage.root?.style.setProperty('color-scheme', isDark ? 'dark' : 'light');
  }, [stage.root, isDark]);

  // the painter of the root lives as long as the stage: its font watch starts now and ends with the stage
  useEffect(() => {
    const painter = stage.root ? stagePainter(stage.root, stage.index) : undefined;
    painter?.connect();
    return () => painter?.dispose();
  }, [stage.root, stage.index]);

  const osDark = useOsDark();
  const { min, max } = options.linkWidth;
  useEffect(() => {
    const root = stage.root;
    if (!root) {
      return;
    }
    const linkWidth = { min, max };
    const id = requestAnimationFrame(() => {
      const paint = { theme, osDark, linkWidth, bounds: stage.base, interactive, xml, staleColor, editing };
      stagePainter(root, stage.index).paint(patches, paint);
      root.dispatchEvent(new Event(PAINTED_EVENT));
    });
    return () => cancelAnimationFrame(id);
  }, [stage.root, stage.index, stage.base, patches, theme, osDark, interactive, min, max, xml, staleColor, editing]);
}
