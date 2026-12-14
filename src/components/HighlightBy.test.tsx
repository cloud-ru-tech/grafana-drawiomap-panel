import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HighlightBy } from './HighlightBy';
import { CONTROL_OPEN_ATTR, OWN_ESCAPE_ATTR, useCardDismiss } from '../interact/useCardState';
import { createHighlightStore } from '../legend/highlightStore';
import type { HighlightGroup } from '../legend/highlightBy';
import { PORTAL_CONTROL_ATTR } from '../visuals/ChartHover';
import { HEADING_HEIGHT, ITEM_HEIGHT } from './highlightListSize';

const value = (label: string) => ({ key: JSON.stringify([label]), label, cells: [label] });
const GROUPS: HighlightGroup[] = [
  { entry: 'role', values: [value('leaf'), value('router'), value('spine')] },
  { entry: 'rack', values: [value('rack-03'), value('rack-14'), value('rack-15')] },
];

function setup(groups = GROUPS, width = 600) {
  const store = createHighlightStore();
  const view = render(
    <div data-testid="dmap-panel">
      <HighlightBy groups={groups} store={store} width={width} />
    </div>
  );
  const trigger = () => screen.getByTestId('dmap-highlight-by-trigger');
  // jsdom has no layout: a panel of 600 x 600 px with the trigger in its top-left corner
  const box = (left: number, top: number, right: number, bottom: number) =>
    ({ x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top, toJSON() {} }) as DOMRect;
  vi.spyOn(screen.getByTestId('dmap-panel'), 'getBoundingClientRect').mockReturnValue(box(0, 0, 600, 600));
  vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue(box(4, 4, 100, 36));
  return { store, trigger, ...view };
}
const list = () => screen.queryByTestId('dmap-highlight-by-list');
const items = () => screen.getAllByRole('menuitemradio');
/**
 * The text of the focused item of the list. Only an item in the list counts: the trigger shows the selected value
 * too, and before the list chunk has loaded the focus can be on the body, whose text is that value.
 */
const focused = () => {
  const active = document.activeElement;
  return active?.getAttribute('role') === 'menuitemradio' && list()?.contains(active)
    ? active.textContent?.trim()
    : undefined;
};
/** The accessible name of a control: its aria-label, or the label that aria-labelledby names. */
const nameOf = (el: Element | null) =>
  el?.getAttribute('aria-label') ??
  document.getElementById(el?.getAttribute('aria-labelledby') ?? '')?.textContent ??
  el?.textContent;
const key = (target: Element, k: string) => fireEvent.keyDown(target, { key: k });

describe('HighlightBy', () => {
  it('shows only the icon with no selection, and the label of the value with one; Clear shows only then', () => {
    const { store, trigger } = setup();
    expect(nameOf(trigger())).toBe('Highlight by');
    expect(trigger().getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    // no visible word: the icon, its tooltip and its accessible name tell what it is
    expect(trigger().textContent).toBe('');
    expect(screen.queryByTestId('dmap-highlight-by-clear')).toBeNull();
    act(() => store.setSelection({ entry: 'rack', key: JSON.stringify(['rack-14']) }));
    expect(nameOf(trigger())).toBe('Highlight by: rack-14');
    expect(trigger().textContent).toContain('rack-14');
    expect(nameOf(screen.getByTestId('dmap-highlight-by-clear'))).toBe('Clear highlight');
  });

  it('a narrow panel shows the icon only also with a selection, with the same name', () => {
    const { store, trigger } = setup(GROUPS, 120);
    act(() => store.setSelection({ entry: 'rack', key: JSON.stringify(['rack-14']) }));
    expect(nameOf(trigger())).toBe('Highlight by: rack-14');
    expect(trigger().textContent).toBe('');
  });

  it('the list starts with the heading "Highlight by": it names the menu and is not an item', async () => {
    const { store, trigger } = setup();
    act(() => trigger().focus());
    key(trigger(), 'ArrowDown');
    await waitFor(() => expect(focused()).toBe('leaf'));
    const heading = list()!.firstElementChild!;
    expect(heading.textContent).toBe('Highlight by');
    const menu = screen.getByRole('menu');
    // the heading is the name of the menu, not a second name
    expect(menu.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(menu.hasAttribute('aria-label')).toBe(false);
    expect(menu.contains(heading)).toBe(false);
    expect(heading.getAttribute('role')).toBeNull();
    expect(heading.hasAttribute('tabindex')).toBe(false);
    // Arrow up from the first item goes round to the last item, not to the heading
    key(document.activeElement!, 'ArrowUp');
    await waitFor(() => expect(focused()).toBe('rack-15'));
    // type-ahead: the heading text does not match
    key(document.activeElement!, 'h');
    expect(focused()).toBe('rack-15');
    // a click on the heading selects nothing and keeps the list open
    fireEvent.pointerDown(heading);
    fireEvent.click(heading);
    expect(list()).not.toBeNull();
    expect(store.get().selection).toBeNull();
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

  it('a long list ends at the visible bottom of its panel: it scrolls', async () => {
    const many: HighlightGroup[] = [
      { entry: 'rack', values: Array.from({ length: 120 }, (_, i) => value(`rack-${String(i).padStart(3, '0')}`)) },
    ];
    const { trigger } = setup(many);
    // the panel from y=100 to y=400, the trigger at its top-left corner
    const rect = (top: number, bottom: number) =>
      ({
        x: 104,
        y: top,
        left: 104,
        top,
        right: 300,
        bottom,
        width: 196,
        height: bottom - top,
        toJSON() {},
      }) as DOMRect;
    vi.spyOn(screen.getByTestId('dmap-panel'), 'getBoundingClientRect').mockReturnValue(rect(100, 400));
    vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue(rect(104, 136));
    fireEvent.click(trigger());
    await waitFor(() => expect(list()).not.toBeNull());
    const { top, maxHeight } = list()!.style;
    expect(parseFloat(top)).toBe(140);
    expect(parseFloat(top) + parseFloat(maxHeight)).toBeLessThanOrEqual(400);
    // type-ahead reaches a value far down the list
    await waitFor(() => expect(focused()).toBe('rack-000'));
    for (const k of 'rack-11') {
      key(document.activeElement!, k);
    }
    await waitFor(() => expect(focused()).toBe('rack-110'));
  });

  it('a low panel gets a list no higher than the room below the trigger, with no minimum', async () => {
    const { trigger } = setup();
    const rect = (top: number, bottom: number) =>
      ({ x: 0, y: top, left: 0, top, right: 100, bottom, width: 100, height: bottom - top, toJSON() {} }) as DOMRect;
    // 66 px below the trigger: the heading and two values
    vi.spyOn(screen.getByTestId('dmap-panel'), 'getBoundingClientRect').mockReturnValue(rect(100, 210));
    vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue(rect(104, 136));
    fireEvent.click(trigger());
    await waitFor(() => expect(list()).not.toBeNull());
    expect(parseFloat(list()!.style.top) + parseFloat(list()!.style.maxHeight)).toBeLessThanOrEqual(210);
  });

  describe('the place of the list', () => {
    const rect = (left: number, top: number, right: number, bottom: number) =>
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
    const viewport = (width: number, height: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
    };
    afterEach(() => viewport(1024, 768));

    it('opens above the trigger when the room below is too small and the room above is larger', async () => {
      viewport(1024, 400);
      const { trigger } = setup();
      // a low panel at the bottom of the viewport: 4 px below the trigger, 60 px above it
      vi.spyOn(screen.getByTestId('dmap-panel'), 'getBoundingClientRect').mockReturnValue(rect(0, 80, 600, 400));
      vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue(rect(4, 360, 100, 392));
      fireEvent.click(trigger());
      await waitFor(() => expect(list()).not.toBeNull());
      const style = list()!.style;
      expect(style.top).toBe('');
      // the list ends 4 px above the trigger and starts at the top of the viewport at most
      expect(parseFloat(style.bottom)).toBe(400 - 356);
      expect(parseFloat(style.maxHeight)).toBeGreaterThan(100);
      await waitFor(() => expect(focused()).toBe('leaf'));
    });

    it('opens no list and keeps the focus on the trigger when the panel has no room for one item', async () => {
      viewport(1024, 40);
      const { trigger } = setup();
      vi.spyOn(screen.getByTestId('dmap-panel'), 'getBoundingClientRect').mockReturnValue(rect(0, 0, 600, 40));
      vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue(rect(4, 4, 100, 36));
      act(() => trigger().focus());
      fireEvent.click(trigger());
      await new Promise((r) => setTimeout(r, 20));
      expect(list()).toBeNull();
      expect(trigger().getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger());
    });

    // the trigger at y=4..36 in a panel from y=0: the room below is the panel bottom - 4 - (36 + 4)
    const lowPanel = (room: number) => {
      const { trigger } = setup();
      vi.spyOn(screen.getByTestId('dmap-panel'), 'getBoundingClientRect').mockReturnValue(rect(0, 0, 600, 44 + room));
      vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue(rect(4, 4, 100, 36));
      act(() => trigger().focus());
      fireEvent.click(trigger());
      return trigger;
    };

    it('opens no list when the room holds the heading but not a whole value under it', async () => {
      const trigger = lowPanel(HEADING_HEIGHT + ITEM_HEIGHT - 1);
      await new Promise((r) => setTimeout(r, 20));
      expect(list()).toBeNull();
      expect(trigger().getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger());
    });

    it('opens the list when the room holds the heading and one value', async () => {
      lowPanel(HEADING_HEIGHT + ITEM_HEIGHT);
      await waitFor(() => expect(focused()).toBe('leaf'));
      expect(parseFloat(list()!.style.maxHeight)).toBe(HEADING_HEIGHT + ITEM_HEIGHT);
    });

    it('the heading does not scroll: only the values below it scroll', async () => {
      lowPanel(HEADING_HEIGHT + ITEM_HEIGHT);
      await waitFor(() => expect(focused()).toBe('leaf'));
      const heading = list()!.firstElementChild as HTMLElement;
      const body = heading.nextElementSibling as HTMLElement;
      expect(body.contains(screen.getByRole('menu'))).toBe(true);
      expect(getComputedStyle(heading).height).toBe(`${HEADING_HEIGHT}px`);
      expect(getComputedStyle(heading).position).not.toBe('sticky');
      expect(getComputedStyle(list()!).overflowY).not.toBe('auto');
      expect(getComputedStyle(body).overflowY).toBe('auto');
    });

    it('stays inside the right edge of the viewport', async () => {
      viewport(500, 768);
      const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200);
      const { trigger } = setup();
      vi.spyOn(screen.getByTestId('dmap-panel'), 'getBoundingClientRect').mockReturnValue(rect(300, 100, 500, 700));
      vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue(rect(420, 104, 480, 136));
      fireEvent.click(trigger());
      await waitFor(() => expect(list()).not.toBeNull());
      expect(parseFloat(list()!.style.left)).toBe(500 - 4 - 200);
      expect(list()!.style.maxWidth).toBe('492px');
      width.mockRestore();
    });
  });

  it('Space in a type-ahead never selects, also when the typed text matches nothing', async () => {
    const { store, trigger } = setup();
    fireEvent.click(trigger());
    await waitFor(() => expect(focused()).toBe('leaf'));
    key(document.activeElement!, 'r');
    await waitFor(() => expect(focused()).toBe('router'));
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(true);
    expect(store.get().selection).toBeNull();
  });

  it('Tab reaches the trigger, then Clear: no other stop in the control', () => {
    const { store, trigger } = setup();
    act(() => store.setSelection({ entry: 'role', key: JSON.stringify(['leaf']) }));
    const control = screen.getByTestId('dmap-highlight-by');
    const stops = [...control.querySelectorAll<HTMLElement>('button, [tabindex]')].filter(
      (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled
    );
    expect(stops).toEqual([trigger(), screen.getByTestId('dmap-highlight-by-clear')]);
  });

  it('Esc on Clear clears the selection, also with a pinned card of the panel', () => {
    const { store } = setup();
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
    act(() => store.setSelection({ entry: 'role', key: JSON.stringify(['leaf']) }));
    const clear = screen.getByTestId('dmap-highlight-by-clear');
    act(() => clear.focus());
    key(clear, 'Escape');
    expect(store.get().selection).toBeNull();
    expect(finish).not.toHaveBeenCalled();
  });

  it('Esc on the trigger clears its selection while a card of another panel is pinned; that card stays', () => {
    const { store, trigger } = setup();
    const other = document.body.appendChild(document.createElement('div'));
    const finish = vi.fn();
    renderHook(() =>
      useCardDismiss({
        open: true,
        pinned: true,
        finish,
        outside: vi.fn(),
        wrapperRef: { current: other },
        cardRef: { current: null },
      })
    );
    act(() => store.setSelection({ entry: 'role', key: JSON.stringify(['leaf']) }));
    act(() => trigger().focus());
    key(trigger(), 'Escape');
    expect(store.get().selection).toBeNull();
    expect(finish).not.toHaveBeenCalled();
    other.remove();
  });

  it('Esc on the open trigger with no selection, while the list chunk still loads, is not for a card of another panel', () => {
    const { trigger } = setup();
    const other = document.body.appendChild(document.createElement('div'));
    const finish = vi.fn();
    renderHook(() =>
      useCardDismiss({
        open: true,
        pinned: true,
        finish,
        outside: vi.fn(),
        wrapperRef: { current: other },
        cardRef: { current: null },
      })
    );
    act(() => trigger().focus());
    fireEvent.click(trigger());
    key(trigger(), 'Escape');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(finish).not.toHaveBeenCalled();
    other.remove();
  });

  it('a pointer down outside closes the list', async () => {
    const { trigger } = setup();
    fireEvent.click(trigger());
    await waitFor(() => expect(list()).not.toBeNull());
    fireEvent.pointerDown(document.body);
    expect(list()).toBeNull();
  });

  it('on a slow runner the list takes a pointer down outside as soon as it shows', async () => {
    // A slow machine: each read of the clock moves it on by 10 ms, so the React scheduler always finds its time slice
    // used up and runs the effects of a commit in a later task. The list must not need that later task.
    const realNow = performance.now.bind(performance);
    let skew = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => realNow() + (skew += 10));
    try {
      const { trigger } = setup();
      fireEvent.click(trigger());
      await waitFor(() => expect(list()).not.toBeNull());
      fireEvent.pointerDown(document.body);
      expect(list()).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it('with a pinned card, Esc on the closed trigger clears only the selection; the next Esc closes the card', () => {
    const { store, trigger } = setup();
    const finish = vi.fn();
    const wrapper = screen.getByTestId('dmap-panel');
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
