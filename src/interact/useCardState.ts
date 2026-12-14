import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { LEGEND_ROW_ATTR } from '../legend/symbolRows';
import { LAYOUT_EVENT } from '../render/events';
import { CHART_LAYER_ATTR, focusCells, followView, markHover } from '../render/linkFocus';
import { paintedClientBox } from '../render/paintedBox';
import type { CellIndex, CellPatch, PatchMap } from '../types';
import { createCardStore, type CardAction } from './cardState';
import { inPortalControl } from '../visuals/ChartHover';
import { patchAt } from './hit';
import { NearLinkFinder } from './nearLink';

/** The attribute of the stage while the pointer is near a link (not on it): the panel CSS shows the hand cursor. */
export const NEAR_ATTR = 'data-dmap-near';

/**
 * Touch screens and other devices without hover: only a tap opens (and pins) the card. The query list is made once
 * for each matchMedia function (a test can replace it) and its `matches` is live, so a pointer move makes no query.
 */
let hoverQuery: { of: typeof window.matchMedia; list: MediaQueryList } | undefined;
const canHover = () => {
  if (typeof window.matchMedia !== 'function') {
    return true;
  }
  if (hoverQuery?.of !== window.matchMedia) {
    hoverQuery = { of: window.matchMedia, list: window.matchMedia('(hover: none)') };
  }
  return !hoverQuery.list.matches;
};

/**
 * The mark of a control in the panel while its portal control is open (the icon button of the problems while the
 * problem list is pinned). The list is in a portal outside the panel: the mark tells the panel that the open list is
 * its own.
 */
export const CONTROL_OPEN_ATTR = 'data-dmap-control-open';

/**
 * The mark of a control in a panel that takes Esc for itself now (the **Highlight by** trigger and its Clear button
 * while a value is selected: Esc clears the selection). Esc on it closes no card, of this panel or of another one:
 * each card listens on the document in the capture phase, so a card that took the key would stop it before the control.
 */
export const OWN_ESCAPE_ATTR = 'data-dmap-own-escape';

/**
 * The elements that take Esc for themselves: a field, a menu or a dialog (an ARIA dialog or alert dialog, or a native
 * `<dialog>`, which the browser closes on Esc). Outside the panel and its card (a select of the dashboard, a query
 * editor, the bindings popup, a confirm dialog), Esc in one of them is not for the card.
 */
const TAKES_ESCAPE = [
  'input',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  'dialog',
].join(', ');

/** A pointer on a chart region: a chart covers the links below it, so no link is near. */
const onChart = (t: EventTarget | null): boolean => t instanceof Element && !!t.closest(`[${CHART_LAYER_ATTR}]`);

/**
 * The card state of the panel: a store outside React (`createCardStore`). The panel view reads only the pinned cell;
 * the card host (CardHost) reads the whole state, so a hover from cell to cell renders only the card. useCardInput
 * adds the events.
 */
export function useCardState() {
  const [store] = useState(createCardStore);
  const cardRef = useRef<HTMLDivElement>(null);
  const inCard = useCallback((t: EventTarget | null) => t instanceof Node && !!cardRef.current?.contains(t), []);
  return { store, dispatch: store.dispatch, cardRef, inCard };
}

interface InputArgs extends ReturnType<typeof useCardState> {
  /** The cell of a pinned card with rows or links: the pointer does not hover while it stays. */
  pinnedCell: string | undefined;
  wrapperRef: RefObject<HTMLDivElement | null>;
  /** The same element as wrapperRef, as state: the pointerleave listener follows it. */
  wrapperEl: HTMLDivElement | null;
  stageRef: RefObject<HTMLDivElement | null>;
  /** The svg root of the stage: the near-link finder reads its links. */
  root: SVGSVGElement | undefined;
  patches: PatchMap;
  index: CellIndex;
  /** The patch opens a card. */
  cardable: (p: CellPatch) => boolean;
  /**
   * The target is a control of the panel (the corner, the problem list, the legend): a click on it leaves the card
   * alone.
   */
  onControl: (t: EventTarget | null) => boolean;
  panZoom: { takeClick: () => boolean; busy: () => boolean };
  /**
   * The cells that stay bright with a hovered cell while the rest of the diagram dims: for a link its two ends, for a
   * node its links and their other ends. Undefined: no focus map, nothing dims (the panel passes none in the mode Off
   * while Shift is up, so a hover there draws no focus).
   */
  focusOf?: (cellId: string) => string[];
}

/** The events of the card: hover, click, tap and Enter open it; Esc, a click outside and leaving the panel close it. */
export function useCardInput(args: InputArgs) {
  const { store, dispatch, inCard, wrapperRef, wrapperEl, stageRef, root, patches, index, cardable } = args;
  const { focusOf } = args;
  // the cell of a pinned card keeps the hover focus (the tint) until the card closes
  const pinnedId = args.pinnedCell;
  const pinned = pinnedId !== undefined;

  // A thin link is hard to hit: a pointer near it (in screen px) catches it when nothing that opens a card is under
  // the pointer. The finder caches the segments and the screen transform; the events below make it read them again.
  const [finder] = useState(() => new NearLinkFinder());
  const near = useRef<string | undefined>(undefined);
  // setNear reads the focus map of now: a change of the map (Shift in the mode Off) does not make a new setNear, so the
  // effects that call setNear on a new setNear do not run (one of them clears the hover)
  const focusRef = useRef(focusOf);
  useLayoutEffect(() => {
    focusRef.current = focusOf;
  }, [focusOf]);
  // a new stage has no mark yet; the stage element outlives its root and keeps the cursor attribute
  useEffect(() => {
    near.current = undefined;
    stageRef.current?.removeAttribute(NEAR_ATTR);
  }, [root, stageRef]);
  // The hovered cell (a link under or near the pointer, or a cell under it): the rest of the diagram dims around it.
  // A link also gets the near class and the hand cursor. While a card is pinned, its cell keeps the mark and the
  // focus: a leave of the pointer, a click or a pan does not take them away.
  const setNear = useCallback(
    (asked: string | undefined) => {
      const id = pinnedId ?? asked;
      if (near.current === id) {
        return;
      }
      near.current = id;
      const link = root ? markHover(root, index, id, focusRef.current) : id !== undefined && !!index.get(id)?.line;
      stageRef.current?.toggleAttribute(NEAR_ATTR, link);
    },
    [root, stageRef, index, pinnedId]
  );
  // no focus map any more (the mode Off with Shift up): a focus that is on goes, and the hover draws none
  useEffect(() => {
    if (!focusOf && root) {
      focusCells(root, index, undefined);
    }
  }, [focusOf, root, index]);
  // The focus map came back (Shift down in the mode Off): the hovered or pinned cell gets the focus at once. A pinned
  // card also gets its focus back at a new setNear (a new stage or index): the new index has no focus yet.
  const focusWas = useRef(focusOf);
  useEffect(() => {
    const turnedOn = focusOf !== undefined && focusWas.current === undefined;
    focusWas.current = focusOf;
    const active = pinnedId ?? (turnedOn ? near.current : undefined);
    if (focusOf && active !== undefined) {
      near.current = undefined;
      setNear(active);
    }
  }, [focusOf, pinnedId, setNear]);
  const frame = useRef<number | undefined>(undefined);
  const stopFrame = useCallback(() => {
    if (frame.current !== undefined) {
      cancelAnimationFrame(frame.current);
      frame.current = undefined;
    }
  }, []);
  useEffect(() => {
    if (!root) {
      return;
    }
    const invalidate = () => finder.invalidate();
    // A new view (a zoom, a pan, a new size) moves the links under a pointer that stays: the mark goes, and the next
    // move checks again.
    const onLayout = () => {
      finder.invalidate();
      const keep = pinnedId;
      // A pinned cell keeps its mark and its focus. The copies of the focus lie in the svg and move with the view box:
      // a pan or a zoom draws them again only when the value labels show or hide (followView), not at each step.
      if (keep !== undefined && near.current === keep && (!focusOf || followView(root, keep))) {
        return;
      }
      if (keep !== undefined) {
        // a pinned cell that does not hold the mark yet, or that has no focus of its own (a cell with no links): mark it
        // again at the new view; for a cell with no links the focus stays clear
        near.current = undefined;
      }
      setNear(keep);
    };
    // the stage layout and any scroll (the stage or the page) move the screen transform
    root.addEventListener(LAYOUT_EVENT, onLayout);
    window.addEventListener('scroll', invalidate, true);
    window.addEventListener('resize', invalidate);
    return () => {
      root.removeEventListener(LAYOUT_EVENT, onLayout);
      window.removeEventListener('scroll', invalidate, true);
      window.removeEventListener('resize', invalidate);
      finder.invalidate();
    };
  }, [root, finder, setNear, pinnedId, focusOf]);
  useEffect(() => () => stopFrame(), [stopFrame]);
  // A pinned card holds the mark and the focus of its cell: the pointer does not hover while it stays. Its close
  // clears them; the next move of the pointer hovers again.
  useEffect(() => {
    stopFrame();
    setNear(pinnedId);
  }, [pinnedId, stopFrame, setNear]);
  /** The patch of the link near the client point that opens a card. */
  const nearPatch = (x: number, y: number, pointerType: string) => {
    if (!root) {
      return undefined;
    }
    const id = finder.find(root, index, x, y, pointerType, (cellId) => {
      const p = patches.get(cellId);
      return !!p && cardable(p);
    });
    return id === undefined ? undefined : patches.get(id);
  };
  // the pointer type of the last pointer down: a click event of an older engine has none
  const downType = useRef('mouse');

  // A card opened from the keyboard gives the focus back to its cell when it closes.
  const opener = useRef<Element | null>(null);
  const finish = useCallback(
    (action: CardAction) => {
      dispatch(action);
      const el = opener.current as (Element & HTMLOrSVGElement) | null;
      opener.current = null;
      if (el?.isConnected) {
        el.focus({ preventScroll: true });
      }
    },
    [dispatch]
  );
  const close = useCallback(() => finish({ type: 'close' }), [finish]);
  // a pointer down outside the panel and the card: the focus stays where the pointer put it
  const outside = useCallback(() => {
    opener.current = null;
    dispatch({ type: 'outside' });
  }, [dispatch]);

  // The pointer leaves the panel: the hover card closes, a pinned card stays. A native listener: React makes
  // onPointerLeave from pointerout, and the browser sends no pointerout when the overlay redraw removed the
  // element under the pointer.
  useEffect(() => {
    if (!wrapperEl) {
      return;
    }
    const onLeave = () => {
      stopFrame();
      setNear(undefined);
      dispatch({ type: 'leave' });
    };
    // the dashboard can move the panel while the pointer is outside it
    const onEnter = () => finder.invalidate();
    const onDown = (e: PointerEvent) => {
      downType.current = e.pointerType || 'mouse';
      // the page can move the panel with no event here (a row that opens above it): a click reads the transform again
      finder.invalidate();
    };
    wrapperEl.addEventListener('pointerleave', onLeave);
    wrapperEl.addEventListener('pointerenter', onEnter);
    wrapperEl.addEventListener('pointerdown', onDown, true);
    return () => {
      wrapperEl.removeEventListener('pointerleave', onLeave);
      wrapperEl.removeEventListener('pointerenter', onEnter);
      wrapperEl.removeEventListener('pointerdown', onDown, true);
    };
  }, [wrapperEl, dispatch, finder, stopFrame, setNear]);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = wrapperRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  // A click or a tap pins the card of the cell. A click on empty space closes it.
  const onClick = (e: React.MouseEvent) => {
    const stageEl = stageRef.current;
    // a drag that moved the view is not a click
    if (
      args.panZoom.takeClick() ||
      inCard(e.target) ||
      args.onControl(e.target) ||
      // a tap on a linked legend row of the diagram toggles its highlight and leaves the card alone
      (e.target instanceof Element && e.target.closest(`[${LEGEND_ROW_ATTR}]`)) ||
      !stageEl
    ) {
      return;
    }
    const pointerType = (e.nativeEvent as Partial<PointerEvent>).pointerType || downType.current;
    const patch =
      patchAt(e.target, stageEl, patches, index, cardable) ??
      (stageEl.contains(e.target as Node) && !onChart(e.target)
        ? nearPatch(e.clientX, e.clientY, pointerType)
        : undefined);
    opener.current = null;
    stopFrame();
    setNear(undefined);
    dispatch({ type: 'pin', at: patch ? { cellId: patch.cellId, ...local(e) } : null });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const stageEl = stageRef.current;
    if ((e.key !== 'Enter' && e.key !== ' ') || !stageEl || inCard(e.target) || !(e.target instanceof Element)) {
      return;
    }
    const patch = patchAt(e.target, stageEl, patches, index, cardable);
    if (!patch) {
      return;
    }
    e.preventDefault();
    const r = wrapperRef.current!.getBoundingClientRect();
    // the painted box: the group box of a cell with a draw.io HTML label is the whole viewport
    const c = e.target.getBoundingClientRect();
    const b = paintedClientBox(e.target) ?? { x: c.left, y: c.top, width: c.width, height: c.height };
    opener.current = e.target;
    dispatch({ type: 'pin', at: { cellId: patch.cellId, x: b.x + b.width / 2 - r.left, y: b.y + b.height - r.top } });
  };
  const moveRef = useRef<(() => void) | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  /** The pointer hovers `patch` (or no cell): the mark and the focus, then the card. */
  const hover = (patch: CellPatch | undefined, at: { clientX: number; clientY: number }) => {
    const card = store.get();
    const same = !!patch && card?.cellId === patch.cellId;
    // the place in the panel is read before the focus writes to the svg: a read after the writes forces a second layout
    const place = patch && !same ? local(at) : undefined;
    setNear(patch?.cellId);
    if (same) {
      // the same cell: only the card moves, with no render
      moveRef.current?.();
      return;
    }
    if (!patch && !card) {
      return;
    }
    dispatch({ type: 'hover', at: patch && place ? { cellId: patch.cellId, ...place } : null });
  };
  // The near-link check runs at most once per frame. The first move runs it at once; the moves after it in the same
  // frame keep only their last position, and the next frame checks that one. A frame with no move ends the chain, so
  // nothing runs while the pointer is still. The frame reads the handler of the last render (the card of now).
  const pending = useRef<{ clientX: number; clientY: number; pointerType: string } | null>(null);
  const runNear = () => {
    const at = pending.current;
    pending.current = null;
    if (!at || pinned) {
      return;
    }
    if (args.panZoom.busy()) {
      setNear(undefined);
      return;
    }
    hover(nearPatch(at.clientX, at.clientY, at.pointerType), at);
  };
  const nearFrame = useRef(runNear);
  useLayoutEffect(() => {
    nearFrame.current = runNear;
  });
  const tick = () => {
    frame.current = undefined;
    if (pending.current) {
      nearFrame.current();
      frame.current = requestAnimationFrame(tick);
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    // Hover is for a mouse or a pen. A pinned card stays until the user closes it or pins another cell.
    const stageEl = stageRef.current;
    if (args.panZoom.busy()) {
      // a drag that pans the view shows no mark
      setNear(undefined);
      return;
    }
    if (e.pointerType === 'touch' || !canHover() || pinned || !stageEl) {
      return;
    }
    pointerRef.current = { x: e.clientX, y: e.clientY };
    const patch = patchAt(e.target, stageEl, patches, index, cardable);
    // A direct hit wins. A link under the pointer (its stroke or its value label) keeps the hover mark. Off the stage
    // (the card, a chart, the corner, the legend) no link is near.
    if (patch || !stageEl.contains(e.target as Node) || onChart(e.target)) {
      stopFrame();
      pending.current = null;
      hover(patch, e);
      return;
    }
    pending.current = { clientX: e.clientX, clientY: e.clientY, pointerType: e.pointerType };
    if (frame.current === undefined) {
      runNear();
      frame.current = requestAnimationFrame(tick);
    }
  };

  return { close, finish, outside, onClick, onKeyDown, onPointerMove, moveRef, pointerRef };
}

interface DismissArgs {
  /** The card of the open cell has rows or links. */
  open: boolean;
  pinned: boolean;
  finish: (action: CardAction) => void;
  outside: () => void;
  wrapperRef: RefObject<HTMLDivElement | null>;
  cardRef: RefObject<HTMLDivElement | null>;
}

/**
 * Esc closes the card. A pointer down outside the panel closes a pinned card. The card host runs it: the listeners
 * follow the open card, and the panel view does not render for them.
 */
export function useCardDismiss({ open, pinned, finish, outside, wrapperRef, cardRef }: DismissArgs) {
  useEffect(() => {
    if (!open) {
      return;
    }
    // Capture phase: Esc closes the card only, Grafana does not also leave the panel view.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') {
        return;
      }
      const target = e.target instanceof Element ? e.target : null;
      const wrapper = wrapperRef.current;
      // a chart with a tooltip hides the tooltip first (ChartHover); the next Esc closes the card
      if (target?.closest('[data-tooltip-open="true"]')) {
        return;
      }
      // An open problem list closes first; the next Esc closes the card. The key is in a list (of any panel), or the
      // list of this panel is open (also when a press on its edge left the focus on the page). A list of another
      // panel does not count: it must not keep this card open.
      if (inPortalControl(target) || wrapper?.querySelector(`[${CONTROL_OPEN_ATTR}]`)) {
        return;
      }
      // a control that takes Esc now, of this panel or of another one: the key is for the control, the card stays
      if (target?.closest(`[${OWN_ESCAPE_ATTR}]`)) {
        return;
      }
      // The key is in a field, a menu or a dialog outside this panel and its card: Esc is for that element. The card
      // stays, and the event goes on to it and to Grafana.
      const own = !!target && (!!wrapper?.contains(target) || !!cardRef.current?.contains(target));
      if (!own && target?.closest(TAKES_ESCAPE)) {
        return;
      }
      e.stopPropagation();
      finish({ type: 'escape' });
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      // the sheet is in a portal outside the panel
      if (pinned && !wrapperRef.current?.contains(t) && !cardRef.current?.contains(t) && !inPortalControl(t)) {
        outside();
      }
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [open, pinned, finish, outside, wrapperRef, cardRef]);
}
