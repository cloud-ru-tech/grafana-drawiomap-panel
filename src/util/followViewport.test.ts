import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  findBars,
  FOLLOW_BOTTOM,
  FOLLOW_TOP,
  FOLLOW_VISIBLE,
  FOLLOWING_ATTR,
  followMaxHeight,
  followOffsets,
  followShift,
  useFollowViewport,
  visibleSpan,
} from './followViewport';

/** An element with a fixed box in client px. */
function boxed(x: number, y: number, width: number, height: number, style = ''): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText = style;
  el.getBoundingClientRect = () => new DOMRect(x, y, width, height);
  document.body.append(el);
  return el;
}

/** `document.elementFromPoint` of the test: the first of `layers` (top first) whose box holds the point. */
function hitTest(layers: () => HTMLElement[]) {
  const hit = vi.fn((x: number, y: number) => {
    for (const el of layers()) {
      const r = el.getBoundingClientRect();
      if (el.isConnected && r.left <= x && x < r.right && r.top <= y && y < r.bottom) {
        return el;
      }
    }
    return null;
  });
  // jsdom has no elementFromPoint
  Object.defineProperty(document, 'elementFromPoint', { value: hit, configurable: true });
  return hit;
}

afterEach(() => {
  // the logic project shares one document: no test leaves a hit test, an observer or an element in it
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('followOffsets', () => {
  const panel = { top: 100, bottom: 900 };

  it('is 0 for a panel that the view shows whole', () => {
    expect(followOffsets(panel, { top: 100, bottom: 900 })).toEqual({ top: 0, bottom: 0 });
  });

  it('moves the bottom items up by the hidden part of the bottom', () => {
    expect(followOffsets(panel, { top: 100, bottom: 560 })).toEqual({ top: 0, bottom: 340, visible: 460 });
  });

  it('moves the top items down by the hidden part of the top', () => {
    expect(followOffsets(panel, { top: 300, bottom: 900 })).toEqual({ top: 200, bottom: 0, visible: 600 });
  });

  it('moves both in a panel taller than the view', () => {
    expect(followOffsets({ top: -200, bottom: 1200 }, { top: 112, bottom: 560 })).toEqual({
      top: 312,
      bottom: 640,
      visible: 448,
    });
  });

  it('moves nothing when the visible part is too small for the items, or there is none', () => {
    expect(followOffsets(panel, { top: 790, bottom: 900 })).toEqual({ top: 0, bottom: 0 });
    expect(followOffsets(panel, { top: 600, bottom: 560 })).toEqual({ top: 0, bottom: 0 });
  });

  it('never moves the items out of the panel', () => {
    // a short panel: the top items stop 40 px above its bottom, the bottom items 40 px below its top
    const short = { top: 0, bottom: 200 };
    expect(followOffsets(short, { top: 180, bottom: 320 }).top).toBeLessThanOrEqual(160);
    expect(followOffsets({ top: 0, bottom: 1000 }, { top: 0, bottom: 130 }).bottom).toBe(870);
  });
});

describe('followShift', () => {
  it('reads the offset that the hook wrote: down for the top items, up for the bottom items', () => {
    const panel = document.createElement('div');
    expect(followShift(panel, false)).toBe(0);
    panel.style.setProperty(FOLLOW_TOP, '120px');
    panel.style.setProperty(FOLLOW_BOTTOM, '40px');
    expect(followShift(panel, false)).toBe(120);
    expect(followShift(panel, true)).toBe(-40);
  });
});

describe('followMaxHeight', () => {
  it('keeps the legend in the visible part while it follows, and is the plain limit else', () => {
    expect(followMaxHeight(300, 8)).toBe('min(300px, max(24px, calc(var(--dmap-follow-visible, 308px) - 8px)))');
    expect(followMaxHeight(12, 8)).toBe('min(12px, max(12px, calc(var(--dmap-follow-visible, 20px) - 8px)))');
  });
});

describe('useFollowViewport', () => {
  /** A panel taller than the view (jsdom: 768 px high): 100 px cut at the top, 52 px at the bottom. */
  function tallPanel() {
    const panel = document.createElement('div');
    document.body.append(panel);
    panel.getBoundingClientRect = () => new DOMRect(0, -100, 600, 920);
    return panel;
  }

  it('writes the offsets before the first frame and removes them on unmount', () => {
    const panel = tallPanel();
    const frame = vi.spyOn(window, 'requestAnimationFrame');
    const { unmount } = renderHook(() => useFollowViewport(panel));
    // no frame ran: the offsets are there for the first paint
    expect(frame).not.toHaveBeenCalled();
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('100px');
    expect(panel.style.getPropertyValue(FOLLOW_BOTTOM)).toBe('52px');
    // the unmount removes them
    unmount();
    expect(panel.style.getPropertyValue(FOLLOW_BOTTOM)).toBe('');
    frame.mockRestore();
    panel.remove();
  });

  /** requestAnimationFrame that keeps the callbacks until `run`; cancelAnimationFrame drops one. */
  function frames() {
    const queue = new Map<number, FrameRequestCallback>();
    let id = 0;
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      queue.set(++id, cb);
      return id;
    });
    const caf = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((n) => void queue.delete(n));
    return {
      pending: () => queue.size,
      run: () => {
        const list = [...queue.values()];
        queue.clear();
        list.forEach((cb) => cb(0));
      },
      restore: () => {
        raf.mockRestore();
        caf.mockRestore();
      },
    };
  }

  it('a pending frame writes nothing after unmount', () => {
    const panel = tallPanel();
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    window.dispatchEvent(new Event('resize'));
    expect(f.pending()).toBe(1);
    unmount();
    expect(f.pending()).toBe(0);
    // the panel moves after the unmount; a frame that ran now would write the offsets again
    panel.getBoundingClientRect = () => new DOMRect(0, -200, 600, 1020);
    f.run();
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('');
    expect(panel.style.getPropertyValue(FOLLOW_BOTTOM)).toBe('');
    f.restore();
    panel.remove();
  });

  it('a new panel element clears the old element and drops pending frames on it', () => {
    const first = tallPanel();
    const second = tallPanel();
    const f = frames();
    const { rerender, unmount } = renderHook(({ panel }) => useFollowViewport(panel), {
      initialProps: { panel: first },
    });
    window.dispatchEvent(new Event('resize'));
    rerender({ panel: second });
    expect(first.style.getPropertyValue(FOLLOW_TOP)).toBe('');
    expect(second.style.getPropertyValue(FOLLOW_TOP)).toBe('100px');
    first.getBoundingClientRect = () => new DOMRect(0, -200, 600, 1020);
    f.run();
    expect(first.style.getPropertyValue(FOLLOW_TOP)).toBe('');
    expect(second.style.getPropertyValue(FOLLOW_TOP)).toBe('100px');
    unmount();
    f.restore();
    first.remove();
    second.remove();
  });
  it('writes the offsets on the target and never on the panel', () => {
    const panel = tallPanel();
    const target = document.createElement('div');
    panel.append(target);
    const { unmount } = renderHook(() => useFollowViewport(panel, target));
    expect(target.style.getPropertyValue(FOLLOW_TOP)).toBe('100px');
    expect(target.style.getPropertyValue(FOLLOW_BOTTOM)).toBe('52px');
    expect(target.style.getPropertyValue(FOLLOW_VISIBLE)).toBe('768px');
    expect(target.hasAttribute(FOLLOWING_ATTR)).toBe(true);
    // the panel holds the diagram: a custom property on it would compute the style of the whole svg again
    expect(panel.getAttribute('style') ?? '').toBe('');
    expect(panel.hasAttribute(FOLLOWING_ATTR)).toBe(false);
    unmount();
    expect(target.getAttribute('style') ?? '').toBe('');
    expect(target.hasAttribute(FOLLOWING_ATTR)).toBe(false);
  });

  it('has the following mark only while an offset is not 0', () => {
    const panel = tallPanel();
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    expect(panel.hasAttribute(FOLLOWING_ATTR)).toBe(true);
    // the whole panel shows
    panel.getBoundingClientRect = () => new DOMRect(0, 10, 600, 500);
    document.dispatchEvent(new Event('scroll'));
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('0px');
    expect(panel.hasAttribute(FOLLOWING_ATTR)).toBe(false);
    unmount();
    f.restore();
  });

  it('a scroll of the page writes the offsets in the event, with no frame', () => {
    const panel = tallPanel();
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    panel.getBoundingClientRect = () => new DOMRect(0, -140, 600, 920);
    document.dispatchEvent(new Event('scroll'));
    // no frame ran: the items move in the frame of the scroll
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('140px');
    expect(panel.style.getPropertyValue(FOLLOW_BOTTOM)).toBe('12px');
    // a scroll of an element around the panel counts too
    panel.getBoundingClientRect = () => new DOMRect(0, -150, 600, 920);
    document.body.dispatchEvent(new Event('scroll'));
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('150px');
    unmount();
    f.restore();
  });

  it('a scroll inside the panel or in another element writes nothing', () => {
    const panel = tallPanel();
    const inner = document.createElement('div');
    panel.append(inner);
    const other = document.createElement('div');
    document.body.append(other);
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    panel.getBoundingClientRect = () => new DOMRect(0, -140, 600, 920);
    // scroll does not bubble: the capture listener of the window sees each one
    inner.dispatchEvent(new Event('scroll'));
    other.dispatchEvent(new Event('scroll'));
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('100px');
    expect(f.pending()).toBe(0);
    unmount();
    f.restore();
  });

  it('a scroll reads the boxes of the known bars; the hit tests run again at an interval and after the scroll', () => {
    vi.useFakeTimers();
    const header = boxed(0, 0, 1024, 80, 'position: fixed');
    const panel = boxed(0, 200, 600, 920);
    const hit = hitTest(() => [header, panel]);
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    // the header is not over the panel yet: it is known from the column above the panel
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('0px');
    const atMount = hit.mock.calls.length;
    expect(atMount).toBeGreaterThan(0);
    for (const top of [100, 20, -60]) {
      panel.getBoundingClientRect = () => new DOMRect(0, top, 600, 920);
      document.dispatchEvent(new Event('scroll'));
    }
    // the top of the panel is 60 px above the view and the header covers 80 px more
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('140px');
    expect(hit.mock.calls.length).toBe(atMount);
    expect(f.pending()).toBe(0);
    // the interval: one frame finds the bars again
    vi.advanceTimersByTime(200);
    expect(f.pending()).toBe(1);
    f.run();
    expect(hit.mock.calls.length).toBeGreaterThan(atMount);
    const afterProbe = hit.mock.calls.length;
    // no scroll since: the timer ends, and nothing runs while the page is still
    vi.advanceTimersByTime(1000);
    expect(f.pending()).toBe(0);
    expect(hit.mock.calls.length).toBe(afterProbe);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
    f.restore();
  });

  it('a bar that left the page counts no more, and the next frame finds the bars again', () => {
    const toast = boxed(0, 0, 1024, 80, 'position: fixed');
    const panel = boxed(0, -60, 600, 920);
    hitTest(() => [toast, panel]);
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('140px');
    toast.remove();
    toast.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    document.dispatchEvent(new Event('scroll'));
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('60px');
    expect(f.pending()).toBe(1);
    unmount();
    f.restore();
  });

  /** A ResizeObserver of the test: `observed` holds its elements, `report` calls back as the browser does. */
  function sizes() {
    const observed = new Set<Element>();
    let report = () => {};
    class Observer {
      constructor(callback: () => void) {
        report = callback;
      }
      observe(el: Element) {
        observed.add(el);
      }
      disconnect() {
        observed.clear();
      }
    }
    vi.stubGlobal('ResizeObserver', Observer);
    return { observed, report: () => report() };
  }

  it('a resize of the window observes the new scrolling ancestors and their content', () => {
    const { observed } = sizes();
    const scroller = document.createElement('div');
    const content = document.createElement('div');
    const panel = document.createElement('div');
    panel.getBoundingClientRect = () => new DOMRect(0, -100, 600, 920);
    content.append(panel);
    scroller.append(content);
    document.body.append(scroller);
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    expect([...observed]).toEqual([panel, document.body]);
    // a narrow window: the element around the panel scrolls now
    scroller.style.overflowY = 'auto';
    window.dispatchEvent(new Event('resize'));
    expect([...observed]).toEqual([panel, document.body, scroller, content]);
    scroller.style.overflowY = '';
    window.dispatchEvent(new Event('resize'));
    expect([...observed]).toEqual([panel, document.body]);
    unmount();
    expect(observed.size).toBe(0);
    f.restore();
  });

  it('a header that grows while the page is still moves the items, with no scroll', () => {
    const { observed, report } = sizes();
    const header = boxed(0, 0, 1024, 80, 'position: fixed');
    const panel = boxed(0, -60, 600, 920);
    hitTest(() => [header, panel]);
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('140px');
    // the size of the bar is observed
    expect(observed.has(header)).toBe(true);
    // the header opens a second row: the browser reports its new size
    header.getBoundingClientRect = () => new DOMRect(0, 0, 1024, 120);
    report();
    expect(f.pending()).toBe(1);
    f.run();
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('180px');
    unmount();
    f.restore();
  });

  it('a new size of a scrolling ancestor moves the items, with no scroll', () => {
    const { observed, report } = sizes();
    const scroller = boxed(0, 104, 1024, 456, 'overflow-y: auto');
    const panel = document.createElement('div');
    panel.getBoundingClientRect = () => new DOMRect(0, 20, 600, 920);
    scroller.append(panel);
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    // the scrolling ancestor shows the panel from 104 px to 560 px
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('84px');
    expect(panel.style.getPropertyValue(FOLLOW_BOTTOM)).toBe('380px');
    // the box of the ancestor is observed, not only its content
    expect(observed.has(scroller)).toBe(true);
    // a row of controls above it wraps to two lines: the ancestor starts lower and is shorter
    scroller.getBoundingClientRect = () => new DOMRect(0, 150, 1024, 410);
    report();
    f.run();
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('130px');
    expect(panel.style.getPropertyValue(FOLLOW_BOTTOM)).toBe('380px');
    unmount();
    f.restore();
  });

  it('a header that hides while the page is still moves the items back, before the next scroll', () => {
    const { observed, report } = sizes();
    const header = boxed(0, 0, 1024, 80, 'position: fixed');
    const panel = boxed(0, -60, 600, 920);
    const layers = [header, panel];
    const hit = hitTest(() => layers);
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('140px');
    // the first report of the observer for its new elements
    report();
    f.run();
    const before = hit.mock.calls.length;
    // kiosk mode: the header has display: none, and the browser reports its empty size
    header.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    layers.shift();
    report();
    f.run();
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('60px');
    // the bars were found again: the hidden header is no bar now, and its size is observed no more
    expect(hit.mock.calls.length).toBeGreaterThan(before);
    expect(observed.has(header)).toBe(false);
    // the report of the elements that are observed again finds the same bars: nothing loops
    report();
    f.run();
    expect(f.pending()).toBe(0);
    unmount();
    f.restore();
  });

  it('a scroll with a hidden bar finds the bars again in the next frame', () => {
    const header = boxed(0, 0, 1024, 80, 'position: fixed');
    const panel = boxed(0, -60, 600, 920);
    hitTest(() => [header, panel]);
    const f = frames();
    const { unmount } = renderHook(() => useFollowViewport(panel));
    expect(f.pending()).toBe(0);
    document.dispatchEvent(new Event('scroll'));
    // the bars are as they were: the scroll needs no hit test
    expect(f.pending()).toBe(0);
    header.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    document.dispatchEvent(new Event('scroll'));
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('60px');
    expect(f.pending()).toBe(1);
    unmount();
    f.restore();
  });
});

describe('findBars and visibleSpan', () => {
  it('finds the bars in the column of the panel from the top of the view, also before they are over the panel', () => {
    const header = boxed(0, 0, 1024, 80, 'position: fixed');
    const controls = boxed(0, 80, 1024, 64, 'position: sticky');
    const panel = boxed(100, 200, 600, 920);
    hitTest(() => [header, controls, panel]);
    const bars = findBars(panel, []);
    expect(bars).toEqual([header, controls]);
    // no bar is over the panel
    expect(visibleSpan(panel.getBoundingClientRect(), [], bars)).toEqual({ top: 200, bottom: 768 });
    // the panel moved up below the two bars
    expect(visibleSpan(new DOMRect(100, 20, 600, 920), [], bars)).toEqual({ top: 144, bottom: 768 });
  });

  it('finds a bar over the top of the panel that does not start at the top of the view', () => {
    const content = boxed(0, 0, 1024, 60);
    const bar = boxed(0, 60, 1024, 50, 'position: sticky');
    const panel = boxed(0, 70, 600, 920);
    hitTest(() => [bar, content, panel]);
    // the column from the top of the view ends at the content: the bar is found at the top of the panel
    expect(findBars(panel, [])).toEqual([bar]);
  });

  it('a dialog, an element around the panel and an element of the panel are no bars', () => {
    const around = boxed(0, 0, 1024, 100, 'position: sticky');
    const panel = boxed(0, 0, 600, 920);
    around.append(panel);
    const own = boxed(0, 0, 600, 30, 'position: sticky');
    panel.append(own);
    // higher than 40 % of the view (768 px)
    const dialog = boxed(0, 0, 1024, 400, 'position: fixed');
    const layers = [own, panel, around];
    hitTest(() => layers);
    expect(findBars(panel, [])).toEqual([]);
    layers.unshift(dialog);
    expect(findBars(panel, [])).toEqual([]);
  });

  it('cuts the span by the scrolling ancestors and ignores a bar beside the middle of the panel', () => {
    const clip = boxed(0, 104, 1024, 456);
    const side = boxed(700, 0, 324, 300, 'position: fixed');
    expect(visibleSpan(new DOMRect(0, 20, 600, 920), [clip], [side])).toEqual({ top: 104, bottom: 560 });
  });
});
