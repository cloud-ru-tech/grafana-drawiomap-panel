import React from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HighlightBy } from './HighlightBy';
import { useCardDismiss } from '../interact/useCardState';
import { createHighlightStore } from '../legend/highlightStore';

// the list chunk does not load (the network)
vi.mock('./HighlightByList', () => ({
  get HighlightByList() {
    throw new Error('Loading chunk highlight-list failed');
  },
}));

const value = { key: '["leaf"]', label: 'leaf', cells: ['a'] };

describe('HighlightBy: the list chunk does not load', () => {
  it('Esc closes the Retry state and gives the focus back; the next Esc closes a pinned card', async () => {
    const store = createHighlightStore();
    render(
      <div data-testid="dmap-panel">
        <HighlightBy groups={[{ entry: 'role', values: [value] }]} store={store} width={600} />
      </div>
    );
    const finish = vi.fn();
    renderHook(() =>
      useCardDismiss({
        open: true,
        pinned: true,
        finish,
        outside: vi.fn(),
        wrapperRef: { current: screen.getByTestId('dmap-panel') as HTMLDivElement },
        cardRef: { current: null },
      })
    );
    const trigger = screen.getByTestId('dmap-highlight-by-trigger');
    const box = (left: number, top: number, right: number, bottom: number) =>
      ({
        x: left,
        y: top,
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
        toJSON() {},
      }) as DOMRect;
    vi.spyOn(screen.getByTestId('dmap-panel'), 'getBoundingClientRect').mockReturnValue(box(0, 0, 600, 600));
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(box(4, 4, 100, 36));
    fireEvent.click(trigger);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    // the state says in words what did not load: the trigger can show only its icon
    expect(screen.getByRole('status').textContent).toContain('The Highlight by list did not load.');
    act(() => retry.focus());
    fireEvent.keyDown(retry, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.hasAttribute('data-dmap-control-open')).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(finish).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(finish).toHaveBeenCalledWith({ type: 'escape' });
  });

  /** Renders the control next to an unrelated dialog field and opens the failed list. */
  async function openFailed() {
    const outsideKey = vi.fn();
    render(
      <>
        <div data-testid="dmap-panel">
          <HighlightBy groups={[{ entry: 'role', values: [value] }]} store={createHighlightStore()} width={600} />
        </div>
        <div role="dialog" onKeyDown={outsideKey}>
          <input aria-label="Dialog field" />
        </div>
      </>
    );
    const trigger = screen.getByTestId('dmap-highlight-by-trigger');
    const box = { x: 4, y: 4, left: 4, top: 4, right: 100, bottom: 36, width: 96, height: 32, toJSON() {} } as DOMRect;
    const panel = { ...box, x: 0, y: 0, left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 } as DOMRect;
    vi.spyOn(screen.getByTestId('dmap-panel'), 'getBoundingClientRect').mockReturnValue(panel);
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(box);
    fireEvent.click(trigger);
    await screen.findByRole('button', { name: 'Retry' });
    return { trigger, outsideKey, field: screen.getByRole('textbox', { name: 'Dialog field' }) };
  }

  it('the focus on an unrelated field closes the Retry state; Esc there stays with that field', async () => {
    const { trigger, outsideKey, field } = await openFailed();
    act(() => field.focus());
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(outsideKey).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field);
  });

  it('a pointer down outside closes the Retry state', async () => {
    const { trigger, field } = await openFailed();
    fireEvent.pointerDown(field);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('Esc outside the control is not taken while the Retry state shows', async () => {
    const { trigger, outsideKey, field } = await openFailed();
    // no focus move (a key sent to an element that does not have the focus, as a keyboard shortcut layer can do)
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(outsideKey).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(trigger);
  });

  it('on a slow runner the Retry state takes a pointer down and Esc as soon as it shows', async () => {
    // A slow machine: each read of the clock moves it on by 10 ms, so the React scheduler always finds its time slice
    // used up and runs the effects of a commit in a later task. The state must not need that later task.
    const realNow = performance.now.bind(performance);
    let skew = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => realNow() + (skew += 10));
    try {
      const first = await openFailed();
      fireEvent.pointerDown(first.field);
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(first.trigger.getAttribute('aria-expanded')).toBe('false');
    } finally {
      clock.mockRestore();
    }
  });
});
