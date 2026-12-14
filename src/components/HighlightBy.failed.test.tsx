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
    const retry = await screen.findByRole('button', { name: 'Retry the list' });
    act(() => retry.focus());
    fireEvent.keyDown(retry, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Retry the list' })).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.hasAttribute('data-dmap-control-open')).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(finish).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(finish).toHaveBeenCalledWith({ type: 'escape' });
  });
});
