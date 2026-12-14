import { useEffect, useMemo, useState } from 'react';
import { endContextOf, type EndContext } from '../binding/edgeEnds';
import { highlightCells } from '../legend/highlight';
import {
  buildHighlightGroups,
  findHighlightValue,
  highlightLit,
  parseHighlightEntry,
  type HighlightGroup,
  type HighlightValue,
} from '../legend/highlightBy';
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
  /** The entries of the **Highlight by** option (`highlightEntries`). Keep the same array while the option is the same. */
  entries: readonly string[];
  /** The diagram XML: the ends of the links of a plain draw.io diagram (`endContextOf`). */
  xml: string | undefined;
}

export interface StageHighlight {
  store: HighlightStore;
  /** The highlight groups of the stage for the **Highlight by** control; empty while the stage builds. */
  groups: HighlightGroup[];
}

const NO_GROUPS: HighlightGroup[] = [];

/** The cells of a value for the ends of one diagram: found once, not at each paint. */
const litCache = new WeakMap<HighlightValue, { ends: EndContext; lit: string[] }>();
function litOf(value: HighlightValue, ends: EndContext): string[] {
  const cached = litCache.get(value);
  if (cached?.ends === ends) {
    return cached.lit;
  }
  const lit = highlightLit(value, ends);
  litCache.set(value, { ends, lit });
  return lit;
}

/**
 * The legend, problem and selection highlight of a stage. The active entry of the panel legend, the marks of a legend
 * row inside the diagram (portograph rows with a symbol), the cells of a problem list row and the highlight selection
 * are not state: a hover or the control writes the store, and only the paint here reads it, so a change does not
 * render the view. `litCells` gives the priority.
 *
 * The store keeps the selection as an entry and a key; the paint finds its cells in the stage of the moment. A
 * selection whose entry is no longer in the option goes at once; a selection whose value the complete stage does not
 * have goes too. While the stage builds (`pending`), the selection stays.
 *
 * Call it after `useStagePaint`: the marks go on in the frame of the patches, after them. The effect runs again for a
 * new stage or new data; a change of the store paints in the next frame with no render.
 */
export function useHighlight(stage: Stage, input: HighlightInput): StageHighlight {
  const { legendMembers, legendShown, patches, problems, entries, xml } = input;
  const [highlight] = useState(createHighlightStore);
  const { root, index, pending } = stage;
  const groups = useMemo(
    () => (pending || entries.length === 0 ? NO_GROUPS : buildHighlightGroups(index, entries)),
    [pending, index, entries]
  );

  // a selection that the option or the diagram no longer has
  useEffect(() => {
    const drop = () => {
      const selection = highlight.get().selection;
      if (!selection) {
        return;
      }
      const inOption = entries.some((raw) => {
        const entry = parseHighlightEntry(raw);
        return 'text' in entry && entry.text === selection.entry;
      });
      if (!inOption || (!pending && !findHighlightValue(groups, selection))) {
        highlight.setSelection(null);
      }
    };
    drop();
    return highlight.subscribe(drop);
  }, [entries, groups, pending, highlight]);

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
        const state = highlight.get();
        const value = state.selection ? findHighlightValue(groups, state.selection) : undefined;
        const lit = litCells(state, {
          all: index.keys(),
          legendMembers,
          legendShown,
          selected: value ? litOf(value, endContextOf(xml, index)) : null,
        });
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
  }, [root, index, legendMembers, legendShown, patches, problems, highlight, groups, xml]);

  // The legend rows of the diagram: a row with a symbol marks the nodes of that symbol.
  useEffect(() => (root ? bindSymbolLegend(root, index, highlight.setRows) : undefined), [root, index, highlight]);
  return { store: highlight, groups };
}
