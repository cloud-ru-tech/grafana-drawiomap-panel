import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HighlightBy } from './HighlightBy';
import { CONTROL_OPEN_ATTR, OWN_ESCAPE_ATTR, useCardDismiss } from '../interact/useCardState';
import { createHighlightStore } from '../legend/highlightStore';
import type { HighlightGroup } from '../legend/highlightBy';
import { PORTAL_CONTROL_ATTR } from '../visuals/ChartHover';

const value = (label: string) => ({ key: JSON.stringify([label]), label, cells: [label] });
const GROUPS: HighlightGroup[] = [
  { entry: 'role', values: [value('leaf'), value('router'), value('spine')] },
  { entry: 'rack', values: [value('rack-03'), value('rack-14'), value('rack-15')] },
];

function setup(groups = GROUPS, width = 600) {
  const store = createHighlightStore();
  const view = render(
    <div data-testid="panel">
      <HighlightBy groups={groups} store={store} width={width} height={300} />
    </div>
  );
  const trigger = () => screen.getByTestId('dmap-highlight-by-trigger');
  return { store, trigger, ...view };
}
const list = () => screen.queryByTestId('dmap-highlight-by-list');
const items = () => screen.getAllByRole('menuitemradio');
const focused = () => document.activeElement?.textContent?.trim();
/** The accessible name of a control: its aria-label, or the label that aria-labelledby names. */
const nameOf = (el: Element | null) =>
  el?.getAttribute('aria-label') ??
  document.getElementById(el?.getAttribute('aria-labelledby') ?? '')?.textContent ??
  el?.textContent;
const key = (target: Element, k: string) => fireEvent.keyDown(target, { key: k });

describe('HighlightBy', () => {
  it('shows "Highlight" with no selection, and the label of the value with one; Clear shows only then', () => {
    const { store, trigger } = setup();
    expect(nameOf(trigger())).toBe('Highlight by');
    expect(trigger().getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(trigger().textContent).toContain('Highlight');
    expect(screen.queryByTestId('dmap-highlight-by-clear')).toBeNull();
    act(() => store.setSelection({ entry: 'rack', key: JSON.stringify(['rack-14']) }));
    expect(nameOf(trigger())).toBe('Highlight by: rack-14');
    expect(trigger().textContent).toContain('rack-14');
    expect(nameOf(screen.getByTestId('dmap-highlight-by-clear'))).toBe('Clear highlight');
  });

  it('a narrow panel shows the icon only, with the same name', () => {
    const { trigger } = setup(GROUPS, 120);
    expect(nameOf(trigger())).toBe('Highlight by');
    expect(trigger().textContent).not.toContain('Highlight');
  });

  it('a click opens the list grouped by entry, in a portal control; a click on a value selects it and closes', async () => {
    const { store, trigger } = setup();
    fireEvent.click(trigger());
    // the list is a chunk of its own: it comes after the load
    await waitFor(() => expect(list()).not.toBeNull());
    expect(list()!.getAttribute(PORTAL_CONTROL_ATTR)).toBe('');
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(trigger().getAttribute(CONTROL_OPEN_ATTR)).toBe('');
    expect(nameOf(screen.getByRole('menu'))).toBe('Highlight by');
    expect(screen.getAllByRole('group').map((g) => g.textContent)).toEqual([
      'roleleafrouterspine',
      'rackrack-03rack-14rack-15',
    ]);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'rack-14' }));
    expect(store.get().selection).toEqual({ entry: 'rack', key: JSON.stringify(['rack-14']) });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('keyboard: Arrow down opens on the first value, arrows move, Enter selects, the focus goes back', async () => {
    const { store, trigger } = setup();
    trigger().focus();
    key(trigger(), 'ArrowDown');
    await waitFor(() => expect(focused()).toBe('leaf'));
    key(document.activeElement!, 'ArrowDown');
    await waitFor(() => expect(focused()).toBe('router'));
    key(document.activeElement!, 'Enter');
    expect(store.get().selection?.key).toBe(JSON.stringify(['router']));
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('opens on the selected value, which is checked', async () => {
    const { store, trigger } = setup();
    act(() => store.setSelection({ entry: 'rack', key: JSON.stringify(['rack-15']) }));
    fireEvent.click(trigger());
    await waitFor(() => expect(focused()).toBe('rack-15'));
    expect(items().map((i) => i.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'false',
      'false',
      'false',
      'true',
    ]);
  });

  it('type-ahead: a letter goes to the next value that starts with it, more letters narrow it', async () => {
    const { trigger } = setup();
    fireEvent.click(trigger());
    await waitFor(() => expect(focused()).toBe('leaf'));
    key(document.activeElement!, 'r');
    await waitFor(() => expect(focused()).toBe('router'));
    key(document.activeElement!, 'a');
    await waitFor(() => expect(focused()).toBe('rack-03'));
  });

  it('Esc closes the list and keeps the selection; Esc on the closed trigger clears it', async () => {
    const { store, trigger } = setup();
    const selection = { entry: 'role', key: JSON.stringify(['leaf']) };
    act(() => store.setSelection(selection));
    fireEvent.click(trigger());
    await waitFor(() => expect(focused()).toBe('leaf'));
    key(document.activeElement!, 'Escape');
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(store.get().selection).toBe(selection);
    expect(trigger().getAttribute(OWN_ESCAPE_ATTR)).toBe('');
    key(trigger(), 'Escape');
    expect(store.get().selection).toBeNull();
    expect(trigger().hasAttribute(OWN_ESCAPE_ATTR)).toBe(false);
  });

  it('Esc on the trigger while the list chunk still loads closes the list and keeps the selection', async () => {
    const { store, trigger } = setup();
    const selection = { entry: 'role', key: JSON.stringify(['leaf']) };
    act(() => store.setSelection(selection));
    fireEvent.click(trigger());
    key(trigger(), 'Escape');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(store.get().selection).toBe(selection);
    expect(list()).toBeNull();
  });

  it('Clear clears the selection and gives the focus to the trigger', () => {
    const { store, trigger } = setup();
    act(() => store.setSelection({ entry: 'role', key: JSON.stringify(['leaf']) }));
    fireEvent.click(screen.getByTestId('dmap-highlight-by-clear'));
    expect(store.get().selection).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('a long list is not higher than the panel: it scrolls', async () => {
    const many: HighlightGroup[] = [
      { entry: 'rack', values: Array.from({ length: 120 }, (_, i) => value(`rack-${String(i).padStart(3, '0')}`)) },
    ];
    const { trigger } = setup(many);
    fireEvent.click(trigger());
    await waitFor(() => expect(list()).not.toBeNull());
    expect(list()!.style.maxHeight).toBe('300px');
    // type-ahead reaches a value far down the list
    await waitFor(() => expect(focused()).toBe('rack-000'));
    for (const k of 'rack-11') {
      key(document.activeElement!, k);
    }
    await waitFor(() => expect(focused()).toBe('rack-110'));
  });

  it('a pointer down outside closes the list', async () => {
    const { trigger } = setup();
    fireEvent.click(trigger());
    await waitFor(() => expect(list()).not.toBeNull());
    fireEvent.pointerDown(document.body);
    expect(list()).toBeNull();
  });

  it('with a pinned card, Esc on the closed trigger clears only the selection; the next Esc closes the card', () => {
    const { store, trigger } = setup();
    const finish = vi.fn();
    const wrapper = screen.getByTestId('panel');
    renderHook(() =>
      useCardDismiss({
        open: true,
        pinned: true,
        finish,
        outside: vi.fn(),
        wrapperRef: { current: wrapper as HTMLDivElement },
        cardRef: { current: null },
      })
    );
    act(() => store.setSelection({ entry: 'role', key: JSON.stringify(['leaf']) }));
    trigger().focus();
    key(trigger(), 'Escape');
    expect(store.get().selection).toBeNull();
    expect(finish).not.toHaveBeenCalled();
    key(trigger(), 'Escape');
    expect(finish).toHaveBeenCalledWith({ type: 'escape' });
  });
});
