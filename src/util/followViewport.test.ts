import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  FOLLOW_BOTTOM,
  FOLLOW_TOP,
  followMaxHeight,
  followOffsets,
  followShift,
  useFollowViewport,
} from './followViewport';

describe('followOffsets', () => {
  const panel = { top: 100, bottom: 900 };

  it('is 0 for a panel that the view shows whole', () => {
    expect(followOffsets(panel, { top: 100, bottom: 900 }, 20)).toEqual({ top: 0, bottom: 0 });
  });

  it('moves the bottom items up by the hidden part of the bottom', () => {
    expect(followOffsets(panel, { top: 100, bottom: 560 }, 20)).toEqual({ top: 0, bottom: 340, visible: 460 });
  });

  it('moves the top items down by the hidden part of the top less the status band, which scrolls away first', () => {
    expect(followOffsets(panel, { top: 112, bottom: 900 }, 20)).toEqual({ top: 0, bottom: 0 });
    expect(followOffsets(panel, { top: 300, bottom: 900 }, 20)).toEqual({ top: 180, bottom: 0, visible: 600 });
    expect(followOffsets(panel, { top: 300, bottom: 900 }, 0)).toEqual({ top: 200, bottom: 0, visible: 600 });
  });

  it('moves both in a panel taller than the view', () => {
    expect(followOffsets({ top: -200, bottom: 1200 }, { top: 112, bottom: 560 }, 0)).toEqual({
      top: 312,
      bottom: 640,
      visible: 448,
    });
  });

  it('moves nothing when the visible part is too small for the items, or there is none', () => {
    expect(followOffsets(panel, { top: 790, bottom: 900 }, 0)).toEqual({ top: 0, bottom: 0 });
    expect(followOffsets(panel, { top: 600, bottom: 560 }, 0)).toEqual({ top: 0, bottom: 0 });
  });

  it('never moves the items out of the panel', () => {
    // a short panel: the top items stop 40 px above its bottom, the bottom items 40 px below its top
    const short = { top: 0, bottom: 200 };
    expect(followOffsets(short, { top: 180, bottom: 320 }, 0).top).toBeLessThanOrEqual(160);
    expect(followOffsets({ top: 0, bottom: 1000 }, { top: 0, bottom: 130 }, 0).bottom).toBe(870);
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

  it('writes the offsets before the first frame, and a new band height changes them with no frame without them', () => {
    const panel = tallPanel();
    const frame = vi.spyOn(window, 'requestAnimationFrame');
    const removed = vi.spyOn(panel.style, 'removeProperty');
    const { rerender, unmount } = renderHook(({ band }) => useFollowViewport(panel, band), {
      initialProps: { band: 0 },
    });
    // no frame ran: the offsets are there for the first paint
    expect(frame).not.toHaveBeenCalled();
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('100px');
    expect(panel.style.getPropertyValue(FOLLOW_BOTTOM)).toBe('52px');
    // the first data brings the status band: the top items move less, nothing is removed, nothing waits for a frame
    rerender({ band: 24 });
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('76px');
    expect(panel.style.getPropertyValue(FOLLOW_BOTTOM)).toBe('52px');
    expect(removed).not.toHaveBeenCalledWith(FOLLOW_TOP);
    expect(removed).not.toHaveBeenCalledWith(FOLLOW_BOTTOM);
    expect(frame).not.toHaveBeenCalled();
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

  it('a band change while a frame is pending, then the unmount: the frame writes nothing after the unmount', () => {
    const panel = tallPanel();
    const f = frames();
    const { rerender, unmount } = renderHook(({ band }) => useFollowViewport(panel, band), {
      initialProps: { band: 0 },
    });
    window.dispatchEvent(new Event('resize'));
    expect(f.pending()).toBe(1);
    rerender({ band: 24 });
    expect(panel.style.getPropertyValue(FOLLOW_TOP)).toBe('76px');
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

  it('a band change while a frame is pending, then a new panel element: the old element gets no offsets again', () => {
    const first = tallPanel();
    const second = tallPanel();
    const f = frames();
    const { rerender, unmount } = renderHook(({ panel, band }) => useFollowViewport(panel, band), {
      initialProps: { panel: first, band: 0 },
    });
    window.dispatchEvent(new Event('resize'));
    rerender({ panel: first, band: 24 });
    rerender({ panel: second, band: 24 });
    expect(first.style.getPropertyValue(FOLLOW_TOP)).toBe('');
    expect(second.style.getPropertyValue(FOLLOW_TOP)).toBe('76px');
    first.getBoundingClientRect = () => new DOMRect(0, -200, 600, 1020);
    f.run();
    expect(first.style.getPropertyValue(FOLLOW_TOP)).toBe('');
    expect(second.style.getPropertyValue(FOLLOW_TOP)).toBe('76px');
    unmount();
    f.restore();
    first.remove();
    second.remove();
  });
});
