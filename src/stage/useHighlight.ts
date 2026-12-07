import { useEffect, useState } from 'react';
import { highlightCells } from '../legend/highlight';
import { createHighlightStore, litCells, type HighlightStore } from '../legend/highlightStore';
import { bindSymbolLegend } from '../legend/symbolRows';
import type { ProblemItem } from '../problems/types';
import type { PatchMap } from '../types';
import type { Stage } from './useStage';

interface HighlightInput {
  /** The cells of the blocks of the panel legend, and whether the legend has blocks. */
  legendMembers: string[];
  legendShown: boolean;
  /** New data: the marks go on again after the paint of new patches, and for the new cells of a problem row. */
  patches: PatchMap;
  problems: readonly ProblemItem[];
}

/**
 * The legend and problem highlight of a stage. The active entry of the panel legend, the marks of a legend row inside
 * the diagram (portograph rows with a symbol) and the cells of a problem list row are not state: a hover writes the
 * store, and only the paint here reads it, so a hover does not render the view. `litCells` gives the priority.
 *
 * Call it after `useStagePaint`: the marks go on in the frame of the patches, after them. The effect runs again for a
 * new stage or new data; a change of the store paints in the next frame with no render.
 */
export function useHighlight(stage: Stage, input: HighlightInput): HighlightStore {
  const { legendMembers, legendShown, patches, problems } = input;
  const [highlight] = useState(createHighlightStore);
  const { root, index } = stage;
  useEffect(() => {
    if (!root) {
      return;
    }
    let frame: number | undefined;
    const paint = () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const lit = litCells(highlight.get(), { all: index.keys(), legendMembers, legendShown });
        highlightCells(root, index, lit.members, lit.hits);
      });
    };
    paint();
    const unsubscribe = highlight.subscribe(paint);
    return () => {
      unsubscribe();
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    };
  }, [root, index, legendMembers, legendShown, patches, problems, highlight]);

  // The legend rows of the diagram: a row with a symbol marks the nodes of that symbol.
  useEffect(() => (root ? bindSymbolLegend(root, index, highlight.setRows) : undefined), [root, index, highlight]);
  return highlight;
}
