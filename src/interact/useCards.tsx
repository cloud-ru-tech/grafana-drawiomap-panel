import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import type { TimeRange } from '@grafana/data';
import { hoverKind } from '../adapter/portograph';
import type { BindResult } from '../binding/bind';
import { endContextOf } from '../binding/edgeEnds';
import { type Marked, markInteractive } from '../render/applier';
import { focusMap } from '../render/linkFocus';
import type { CellIndex, CellPatch, FocusMode, HoverKind, PatchMap } from '../types';
import { CardHost, hasContent } from './CardHost';
import { buildCard, opensCard, type CardContext } from './cardModel';
import { pinnedCellOf } from './cardState';
import { interactiveCells } from './hit';
import { resolveShift, shiftKindAt, type ShiftKind } from './shiftMode';
import { useCardInput, useCardState } from './useCardState';
import { useShiftHeld } from './useShiftHeld';

interface CardsInput {
  /** The svg root and the cells of the stage. */
  root: SVGSVGElement | undefined;
  index: CellIndex;
  /** The shown diagram: a new hash closes the card, the XML gives the link ends of the hover focus. */
  diagramHash: string | undefined;
  diagramXml: string | undefined;
  /** The bind result at the current clock, its patches and the card inputs of the bind. */
  bound: BindResult;
  patches: PatchMap;
  ctx: CardContext;
  /** The **Hover kinds** option: only cells of these kinds open a card. */
  hoverKinds: readonly HoverKind[];
  /** The **Hover focus** option. */
  focusMode: FocusMode;
  /** The panel wrapper, as a ref and as state (the listeners follow the element), and the stage element. */
  wrapperRef: RefObject<HTMLDivElement | null>;
  wrapperEl: HTMLDivElement | null;
  stageRef: RefObject<HTMLDivElement | null>;
  /** The size of the panel: the card stays inside it. */
  width: number;
  height: number;
  timeRange: TimeRange;
  timeZone?: string;
  /**
   * The target is a control of the panel (the corner, the problem list, the legend): a click on it leaves the card
   * alone.
   */
  onControl: (t: EventTarget | null) => boolean;
  /** The gestures of the view: a drag that moved the view is not a click, and a gesture in progress shows no hover. */
  panZoom: { takeClick: () => boolean; busy: () => boolean };
}

/**
 * The cards of the panel: which cells open one, the card state and its events, the hover focus with the Shift key, and
 * the card host element.
 *
 * The panel view calls it and renders `host` as the last child of the wrapper, in every pass. The view reads only the
 * cell of a pinned card here: a hover from cell to cell writes the card store, and only the card host renders.
 */
export function useCards(input: CardsInput) {
  const { root, index, diagramHash, diagramXml, bound, patches, ctx, hoverKinds, focusMode } = input;
  const { wrapperRef, wrapperEl, stageRef } = input;
  const { store, dispatch, cardRef, inCard } = useCardState();

  // Close the card when the diagram changes (state adjustment during render). The card host renders in this pass too
  // and reads the dropped state. Limit: if React throws this render away (a transition, Suspense), the state is dropped
  // already and the shown card stays until the next notify or render.
  const [shownHash, setShownHash] = useState(diagramHash);
  if (shownHash !== diagramHash) {
    setShownHash(diagramHash);
    store.adjust({ type: 'diagram-changed' });
  }
  // The open card: the bindings or the diagram changed and its cell has no patch now. The card host renders in this
  // pass too (its bind result is new) and reads the dropped state. The same limit as the diagram change above: a
  // render that React throws away still drops the state.
  const openCard = store.get();
  if (openCard && !patches.has(openCard.cellId)) {
    store.adjust({ type: 'stale-cell' });
  }
  // The view reads only the cell of a pinned card: a hover from cell to cell renders the card host, not the view.
  const pinnedCell = useSyncExternalStore(store.subscribe, () => pinnedCellOf(store.get()));
  // The pinned card resolves its rows here: the pin, the focus and Shift depend on its content. A data refresh
  // updates it in place.
  const pinnedModel = useMemo(
    () => (pinnedCell === undefined ? undefined : buildCard(pinnedCell, bound, ctx)),
    [pinnedCell, bound, ctx]
  );
  // A pinned card without rows and links has nothing to show: it is not open, and the pointer hovers again.
  const openPinned = hasContent(pinnedModel) ? pinnedCell : undefined;

  // Only the cell kinds of the Hover kinds option open a card (the canvas, groups and the legend do not by default),
  // and only when the card has rows or links. Computed once per data update: these cells get the hand cursor.
  const interactive = useMemo(
    () =>
      interactiveCells(patches, index, (p) => {
        const entry = index.get(p.cellId);
        return !!entry && hoverKinds.includes(hoverKind(entry)) && opensCard(p, bound.cells.get(p.cellId)?.uses);
      }),
    [patches, bound, index, hoverKinds]
  );
  const cardable = (p: CellPatch) => interactive.has(p.cellId);
  // The cells that open a card get the interactive mark. The applier, the overlay and the labels do not read or write
  // it, so its place in the frame does not matter.
  const marked = useRef<Marked>();
  useEffect(() => {
    if (!root) {
      return;
    }
    const id = requestAnimationFrame(() => {
      marked.current = markInteractive(index, interactive, marked.current);
    });
    return () => cancelAnimationFrame(id);
  }, [root, index, interactive]);

  // the cells that stay bright with a hovered link or node (built once for a diagram, not on each hover)
  const focusOf = useMemo(() => {
    const ends = endContextOf(diagramXml, index);
    return focusMap(index, ends.ends, ends.parents);
  }, [diagramXml, index]);
  // What Shift does in the mode `on` depends on the moment it goes down (`shiftKindAt`); the kind holds until the key
  // goes up.
  const shiftHeld = useShiftHeld();
  const [shiftKind, setShiftKind] = useState<ShiftKind>(undefined);
  const [shiftSeen, setShiftSeen] = useState(false);
  if (shiftSeen !== shiftHeld) {
    // state from the change of the key (adjust state during render)
    setShiftSeen(shiftHeld);
    // the card host writes whether a hover card is open: the view does not render for a hover
    setShiftKind(shiftKindAt(shiftHeld, focusMode, store.hoverOpen()));
  }
  const shift = resolveShift({ focusMode, held: shiftHeld, kind: shiftKind, pinned: openPinned !== undefined });

  const events = useCardInput({
    store,
    dispatch,
    cardRef,
    inCard,
    pinnedCell: openPinned,
    wrapperRef,
    wrapperEl,
    stageRef,
    root,
    patches,
    index,
    cardable,
    onControl: input.onControl,
    panZoom: input.panZoom,
    // no focus map draws no focus at all: a hover pays for no copies, and a paint copies nothing again
    focusOf: shift.focusDrawn ? focusOf : undefined,
  });
  /** Closes the card and leaves the focus where it is: for a control of the panel that opens something else. */
  const close = useCallback(() => dispatch({ type: 'close' }), [dispatch]);

  const host = (
    <CardHost
      store={store}
      cardRef={cardRef}
      pinnedCell={pinnedCell}
      pinnedModel={pinnedModel}
      bound={bound}
      ctx={ctx}
      hidden={shift.cardHidden}
      width={input.width}
      height={input.height}
      anchor={wrapperEl}
      wrapperRef={wrapperRef}
      timeRange={input.timeRange}
      timeZone={input.timeZone}
      onClose={events.close}
      finish={events.finish}
      outside={events.outside}
      pointerRef={events.pointerRef}
      moveRef={events.moveRef}
    />
  );
  return {
    /** The card host element: the view renders it in every pass. */
    host,
    onClick: events.onClick,
    onKeyDown: events.onKeyDown,
    onPointerMove: events.onPointerMove,
    /** The focus must not show: the view writes the hidden mark on the wrapper. */
    focusHidden: shift.focusHidden,
    /** The target is in the card. */
    inCard,
    close,
    /** The cells that open a card: the painter gives them the role of a button. */
    interactive,
  };
}
