import { useLayoutEffect } from 'react';

/** The px that the top items (the corner row, a top legend) move down to stay in the visible part of the panel. */
export const FOLLOW_TOP = '--dmap-follow-top';
/** The px that the bottom items (a bottom legend, the last data timestamp) move up. */
export const FOLLOW_BOTTOM = '--dmap-follow-bottom';
/** The height in px of the visible part of the panel, while the items follow it; absent when the whole panel shows. */
export const FOLLOW_VISIBLE = '--dmap-follow-visible';

/** The attribute of the element with the offsets while an offset is not 0: the items are on their own layers. */
export const FOLLOWING_ATTR = 'data-dmap-following';

/** The CSS `translate` of an item at the top of the panel. */
export const followTop = `0 var(${FOLLOW_TOP}, 0px)`;
/** The CSS `translate` of an item at the bottom of the panel. */
export const followBottom = `0 calc(-1 * var(${FOLLOW_BOTTOM}, 0px))`;

/** A visible part smaller than this does not move the items: they would not fit in it. */
export const MIN_FOLLOW = 120;
/** The items keep this much of the panel below the top items and above the bottom items: they never leave the panel. */
const KEEP = 40;
/** A fixed or sticky element higher than this part of the view is a dialog or a backdrop, not a bar of the page. */
const MAX_BAR = 0.4;

/**
 * The CSS `max-height` of a legend at its corner: at most `px`, and at most the visible part of the panel less
 * `inset` px while the items follow the view, but not less than 24 px (the chip of the legend stays).
 */
export const followMaxHeight = (px: number, inset: number) =>
  `min(${px}px, max(${Math.min(px, 24)}px, calc(var(${FOLLOW_VISIBLE}, ${px + inset}px) - ${inset}px)))`;

/**
 * The px that an item in `target` is moved by now (down > 0): the CSS variable that `useFollowViewport` wrote on
 * `target` (the parent of the item). The layout place of the item is its drawn place less this.
 */
export function followShift(target: HTMLElement, atBottom: boolean): number {
  const value = parseFloat(target.style.getPropertyValue(atBottom ? FOLLOW_BOTTOM : FOLLOW_TOP)) || 0;
  return atBottom ? -value : value;
}

/** A vertical span in client px. */
export interface Span {
  top: number;
  bottom: number;
}

/** The edges of a box in client px (a `DOMRect` has them). */
export interface Edges extends Span {
  left: number;
  right: number;
}

/** The scrolling ancestors of `el` (they clip it), read once: the layout of the page around a panel seldom changes. */
export function scrollingAncestors(el: Element): Element[] {
  const out: Element[] = [];
  for (let e = el.parentElement; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
    if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(e).overflowY)) {
      out.push(e);
    }
  }
  return out;
}

/**
 * The bar of the page at `hit`: a fixed or sticky element, outside the panel and not around it, at most `MAX_BAR` of
 * the view high (a dialog, a drawer or a sheet is higher, or it is not a bar of the page).
 */
function barOf(hit: Element | null, panel: Element, viewHeight: number): Element | undefined {
  for (let e = hit; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
    if (e === panel || panel.contains(e) || e.contains(panel)) {
      return undefined;
    }
    const position = getComputedStyle(e).position;
    if (position === 'fixed' || position === 'sticky') {
      return e.getBoundingClientRect().height <= viewHeight * MAX_BAR ? e : undefined;
    }
  }
  return undefined;
}

/** The visual viewport, in client px. */
function viewRect(): { top: number; height: number; left: number; width: number } {
  const viewport = window.visualViewport;
  return {
    top: viewport?.offsetTop ?? 0,
    height: viewport?.height ?? window.innerHeight,
    left: viewport?.offsetLeft ?? 0,
    width: viewport?.width ?? window.innerWidth,
  };
}

/** The part of the box `r` that the view and the scrolling ancestors show, and the x of the hit tests in it. */
function clippedSpan(r: Edges, clips: readonly Element[]): Span & { x: number } {
  const view = viewRect();
  let top = Math.max(r.top, view.top);
  let bottom = Math.min(r.bottom, view.top + view.height);
  for (const clip of clips) {
    const c = clip.getBoundingClientRect();
    top = Math.max(top, c.top);
    bottom = Math.min(bottom, c.bottom);
  }
  const left = Math.max(r.left, view.left);
  const right = Math.min(r.right, view.left + view.width);
  const x = Math.min(Math.max((left + right) / 2, view.left), view.left + view.width - 1);
  return { top, bottom, x };
}

/** The most bars in one column: the Grafana header, the dashboard controls, and one more. */
const MAX_BARS = 3;

/**
 * The bars of the page that are over the panel now, or that a scroll can bring over it: the fixed and sticky elements
 * in the column of the panel. They are found with hit tests, so the panel needs no knowledge of the Grafana layout:
 * from the top of the view down (the Grafana header, then the dashboard controls below it), and at the top of the
 * visible part of the panel (a bar that the first column missed). Grafana has no bar at the bottom: the bottom is not
 * hit-tested, so a sheet or a dialog there never counts.
 *
 * A hit test and the style reads of its ancestors cost much more than a box read: `useFollowViewport` keeps the bars,
 * and a scroll reads only their boxes (`visibleSpan`).
 */
export function findBars(
  panel: Element,
  clips: readonly Element[],
  r: Edges = panel.getBoundingClientRect()
): Element[] {
  if (typeof document.elementFromPoint !== 'function') {
    return [];
  }
  const view = viewRect();
  const span = clippedSpan(r, clips);
  const bars: Element[] = [];
  // a bar can sit below another bar (the dashboard controls below the header): test again below each one
  const column = (from: number) => {
    let y = from;
    for (let i = 0; i < MAX_BARS; i++) {
      const bar = barOf(document.elementFromPoint(span.x, y + 1), panel, view.height);
      if (!bar) {
        return;
      }
      if (!bars.includes(bar)) {
        bars.push(bar);
      }
      y = Math.max(y + 1, bar.getBoundingClientRect().bottom);
    }
  };
  column(view.top);
  if (span.bottom > span.top) {
    column(span.top);
  }
  return bars;
}

/**
 * The part of the box `r` of the panel that the user can see, in client px: the visual viewport, cut by the scrolling
 * ancestors (`clips`) and by the `bars` of the page over the top of the panel (`findBars`). It reads only boxes: a bar
 * counts while its box is over the top of the visible part.
 */
export function visibleSpan(r: Edges, clips: readonly Element[], bars: readonly Element[]): Span {
  const span = clippedSpan(r, clips);
  let top = span.top;
  if (bars.length && span.bottom > top) {
    const boxes = bars.map((bar) => bar.getBoundingClientRect());
    for (let i = 0; i < boxes.length && span.bottom > top; i++) {
      const y = top + 1;
      const over = boxes.find((b) => b.top <= y && y < b.bottom && b.left <= span.x && span.x < b.right);
      if (!over) {
        break;
      }
      top = Math.max(top, over.bottom);
    }
  }
  return { top, bottom: span.bottom };
}

/**
 * How far the top items and the bottom items move, and the visible height. The items never leave the panel, and a
 * visible part smaller than `MIN_FOLLOW` (or none) moves nothing.
 */
export function followOffsets(panel: Span, visible: Span): { top: number; bottom: number; visible?: number } {
  const height = panel.bottom - panel.top;
  const shown = visible.bottom - visible.top;
  if (shown < MIN_FOLLOW) {
    return { top: 0, bottom: 0 };
  }
  const cutTop = Math.min(Math.max(visible.top - panel.top, 0), height);
  const cutBottom = Math.min(Math.max(panel.bottom - visible.bottom, 0), height);
  const top = Math.round(Math.min(cutTop, Math.max(0, height - KEEP)));
  const bottom = Math.round(Math.min(cutBottom, Math.max(0, height - KEEP)));
  return top || bottom ? { top, bottom, visible: Math.round(shown) } : { top: 0, bottom: 0 };
}

/** While the page scrolls, the bars are found again at this interval in ms, and once more after the last scroll. */
const PROBE_MS = 200;

/**
 * Keeps the corner row, the legend and the last data timestamp in the visible part of a panel that is taller than the
 * view or partly scrolled out of it. The offsets are CSS variables on `target`, the element around these items (the
 * controls overlay of the panel): the items move with CSS `translate`, with no render. `target` must not hold the
 * diagram: a custom property is inherited, so a write on an ancestor of the svg computes the style of every node of
 * the diagram again, on each frame of a scroll. `target` has `FOLLOWING_ATTR` while an offset is not 0.
 *
 * - A scroll of the page (or of an element around the panel) computes the offsets at once, in the scroll event: the
 *   browser sends it once per frame, before the paint, so the items move in the frame of the scroll. It reads only
 *   boxes: the bars of the page are kept from the last hit tests.
 * - A resize of the window, a move of the panel in the view (the intersection observer), a new size of the panel, of
 *   a scrolling ancestor or of a known bar (a header that grows, or that hides, while the page is still), and the
 *   pointer on the panel find the bars again and compute the offsets once per frame. A scroll does it too, every
 *   `PROBE_MS` and once after its end.
 *
 * Nothing runs while the page is still, and nothing for a panel out of view. A panel in an iframe (an embedded panel)
 * follows only the scroll inside its own frame.
 *
 * The offsets are computed before the paint at the mount: the items never show at their place with no offset. Only
 * the unmount, or a new element, removes the offsets.
 */
export function useFollowViewport(panel: HTMLElement | null, target: HTMLElement | null = panel): void {
  useLayoutEffect(() => {
    if (!panel || !target) {
      return;
    }
    // the pending frame; it is cancelled at the cleanup
    let frame: number | undefined;
    // the timer that finds the bars again while the page scrolls
    let probeTimer: ReturnType<typeof setTimeout> | undefined;
    let scrolled = false;
    // the cleanup ran (unmount, or a new element): a late callback writes nothing on this element
    let disposed = false;
    let last = '';
    let clips = scrollingAncestors(panel);
    let bars: Element[] = [];
    let inView = true;
    const write = (top: number, bottom: number, visible?: number) => {
      if (disposed) {
        return;
      }
      const key = `${top}|${bottom}|${visible}`;
      if (key === last) {
        return;
      }
      last = key;
      target.style.setProperty(FOLLOW_TOP, `${top}px`);
      target.style.setProperty(FOLLOW_BOTTOM, `${bottom}px`);
      if (visible === undefined) {
        target.style.removeProperty(FOLLOW_VISIBLE);
      } else {
        target.style.setProperty(FOLLOW_VISIBLE, `${visible}px`);
      }
      target.toggleAttribute(FOLLOWING_ATTR, top !== 0 || bottom !== 0);
    };
    // the offsets from the known bars: box reads only
    const follow = () => {
      if (disposed || !inView) {
        return;
      }
      const r = panel.getBoundingClientRect();
      const { top, bottom, visible } = followOffsets(r, visibleSpan(r, clips, bars));
      write(top, bottom, visible);
    };
    // The sizes that change how much of the panel shows, with no scroll and no resize of the window:
    // - the panel;
    // - each scrolling ancestor (its box clips the panel) and its content (a row above the panel that opens or
    //   closes moves a tall panel that fills the view, and the intersection observer sees no change of the visible
    //   fraction);
    // - the body;
    // - each known bar: a header that grows covers more of the panel, a bar that hides or leaves the page covers
    //   none (its box is then empty).
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : undefined;
    const observeSizes = () => {
      if (!ro) {
        return;
      }
      ro.disconnect();
      const sized = new Set<Element>([panel, document.body, ...bars]);
      for (const clip of clips) {
        sized.add(clip);
        if (clip.firstElementChild) {
          sized.add(clip.firstElementChild);
        }
      }
      sized.forEach((el) => ro.observe(el));
    };
    // finds the bars again, then the offsets; it leaves a pending frame as it is (the cleanup cancels it)
    const compute = () => {
      if (disposed || !inView) {
        return;
      }
      const found = findBars(panel, clips);
      const same = found.length === bars.length && found.every((bar, i) => bar === bars[i]);
      bars = found;
      if (!same) {
        // the observer reports each new element once: that frame finds the same bars and observes nothing again
        observeSizes();
      }
      follow();
    };
    const onFrame = () => {
      frame = undefined;
      compute();
    };
    const schedule = () => {
      if (!disposed) {
        frame ??= requestAnimationFrame(onFrame);
      }
    };
    const onProbe = () => {
      probeTimer = undefined;
      if (scrolled && !disposed) {
        scrolled = false;
        schedule();
        probeTimer = setTimeout(onProbe, PROBE_MS);
      }
    };
    const onViewScroll = () => {
      if (disposed || !inView) {
        return;
      }
      // A bar that left the page (a notification) or that hides (display: none) has an empty box and covers
      // nothing now: the next frame finds the bars again.
      if (bars.some((bar) => !bar.isConnected || bar.getBoundingClientRect().height === 0)) {
        schedule();
      }
      follow();
      scrolled = true;
      probeTimer ??= setTimeout(onProbe, PROBE_MS);
    };
    // only a scroll of the page or of an element around the panel moves it: not a scroll inside the legend, a card,
    // or a dialog
    const onScroll = (e: Event) => {
      const t = e.target;
      if (t === document || t === window || (t instanceof Node && t.contains(panel))) {
        onViewScroll();
      }
    };
    // a new size of the window can give the page other scrolling ancestors (a layout for a narrow screen)
    const onResize = () => {
      clips = scrollingAncestors(panel);
      observeSizes();
      schedule();
    };
    // A move of the panel with no scroll (a row above it opens or closes, the controls wrap) changes how much of it
    // shows: the observer reports each step of 5 %. It also stops the work for a panel out of view.
    const io =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver(
            (entries) => {
              inView = entries[entries.length - 1].isIntersecting;
              if (inView) {
                schedule();
              } else {
                write(0, 0);
              }
            },
            { threshold: Array.from({ length: 21 }, (_, i) => i / 20) }
          )
        : undefined;
    io?.observe(panel);
    // before the paint: the items show at their place in the visible part from the first frame
    compute();
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('scroll', onViewScroll);
    // the pointer comes back to the panel: a change that no event reported shows now at the latest
    panel.addEventListener('pointerenter', schedule);
    observeSizes();
    return () => {
      disposed = true;
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
        frame = undefined;
      }
      clearTimeout(probeTimer);
      io?.disconnect();
      ro?.disconnect();
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', onViewScroll);
      panel.removeEventListener('pointerenter', schedule);
      target.style.removeProperty(FOLLOW_TOP);
      target.style.removeProperty(FOLLOW_BOTTOM);
      target.style.removeProperty(FOLLOW_VISIBLE);
      target.removeAttribute(FOLLOWING_ATTR);
    };
  }, [panel, target]);
}
