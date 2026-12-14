import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTROL_OPEN_ATTR, OWN_ESCAPE_ATTR, useCardDismiss } from './useCardState';
import { PORTAL_CONTROL_ATTR } from '../visuals/ChartHover';

/** A panel wrapper and a card (a sheet in a portal outside the panel), with the dismiss listeners of an open card. */
function openCard(over: { open?: boolean; pinned?: boolean } = {}) {
  const wrapper = document.createElement('div');
  const card = document.createElement('div');
  document.body.append(wrapper, card);
  const finish = vi.fn();
  const outside = vi.fn();
  const hook = renderHook(() =>
    useCardDismiss({
      open: over.open ?? true,
      pinned: over.pinned ?? true,
      finish,
      outside,
      wrapperRef: { current: wrapper },
      cardRef: { current: card },
    })
  );
  return { wrapper, card, finish, outside, ...hook };
}

/** An element of `html` in `parent`. */
function add<T extends HTMLElement = HTMLElement>(parent: Element, html: string): T {
  parent.insertAdjacentHTML('beforeend', html);
  return parent.lastElementChild as T;
}

/** Sends Esc to `target`. Returns true when the event reached the bubble phase of the document (Grafana gets it). */
function escape(target: Element): boolean {
  let reached = false;
  const onKey = () => {
    reached = true;
  };
  document.addEventListener('keydown', onKey);
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  document.removeEventListener('keydown', onKey);
  return reached;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('useCardDismiss: Esc', () => {
  it('closes the card for a key on the page, in the panel and in the card, and keeps the event from Grafana', () => {
    const { wrapper, card, finish } = openCard();
    expect(escape(document.body)).toBe(false);
    expect(finish).toHaveBeenLastCalledWith({ type: 'escape' });
    // a cell of the panel has the focus
    expect(escape(add(wrapper, '<div tabindex="0"></div>'))).toBe(false);
    // a field and a menu of the panel or of the card are its own
    expect(escape(add(wrapper, '<input />'))).toBe(false);
    expect(escape(add(card, '<div role="dialog"><button></button></div>').firstElementChild!)).toBe(false);
    expect(escape(add(card, '<input />'))).toBe(false);
    expect(finish).toHaveBeenCalledTimes(5);
  });

  it('leaves the card open and lets the event through for a field, a menu or a dialog outside the panel', () => {
    const { finish } = openCard();
    const outside = [
      add(document.body, '<input />'),
      add(document.body, '<textarea></textarea>'),
      add(document.body, '<select></select>'),
      add(document.body, '<div contenteditable="true"></div>'),
      // an option of an open select of the dashboard
      add(document.body, '<div role="listbox"><div role="option" tabindex="-1"></div></div>').firstElementChild!,
      add(document.body, '<div role="menu"><button role="menuitem"></button></div>').firstElementChild!,
      add(document.body, '<div role="dialog"><button></button></div>').firstElementChild!,
    ];
    for (const target of outside) {
      expect(escape(target), target.outerHTML).toBe(true);
    }
    expect(finish).not.toHaveBeenCalled();
    // a plain element outside the panel and an element that is not editable still close the card
    expect(escape(add(document.body, '<button></button>'))).toBe(false);
    expect(escape(add(document.body, '<div contenteditable="false" tabindex="0"></div>'))).toBe(false);
    expect(finish).toHaveBeenCalledTimes(2);
  });

  it('leaves the card open for Esc in a native dialog or an alert dialog outside the panel', () => {
    const { wrapper, card, finish } = openCard();
    // a native <dialog> (showModal): the browser closes it on Esc; a confirm dialog of Grafana is an alertdialog
    const native = add(document.body, '<dialog open><button></button></dialog>');
    const alert = add(document.body, '<div role="alertdialog"><button></button></div>');
    expect(escape(native.firstElementChild!)).toBe(true);
    expect(escape(native)).toBe(true);
    expect(escape(alert.firstElementChild!)).toBe(true);
    expect(finish).not.toHaveBeenCalled();
    // a dialog of the panel or of the card is its own: Esc closes the card
    expect(escape(add(wrapper, '<dialog open><button></button></dialog>').firstElementChild!)).toBe(false);
    expect(escape(add(card, '<div role="alertdialog"><button></button></div>').firstElementChild!)).toBe(false);
    expect(finish).toHaveBeenCalledTimes(2);
  });

  it('a control that takes Esc (the Highlight by trigger with a selection), of any panel, keeps the card open', () => {
    const { wrapper, finish } = openCard();
    const trigger = add(wrapper, `<button ${OWN_ESCAPE_ATTR}=""><span></span></button>`);
    expect(escape(trigger)).toBe(true);
    expect(escape(trigger.firstElementChild!)).toBe(true);
    expect(finish).not.toHaveBeenCalled();
    // the same mark in another panel: the key is for that control, and this card stays too
    const other = add(document.body, `<div><button ${OWN_ESCAPE_ATTR}=""></button></div>`);
    expect(escape(other.firstElementChild!)).toBe(true);
    expect(finish).not.toHaveBeenCalled();
    // a plain element of another panel still closes the card
    expect(escape(add(document.body, '<div><button></button></div>').firstElementChild!)).toBe(false);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it('an open problem list of another panel does not keep this card open', () => {
    const { finish } = openCard();
    // the pinned list of another panel, in its own portal; the key is on the page
    add(document.body, `<div><div ${PORTAL_CONTROL_ATTR}=""></div></div>`);
    const otherPanel = add(document.body, `<div><div ${CONTROL_OPEN_ATTR}=""></div></div>`);
    expect(otherPanel).not.toBeNull();
    expect(escape(document.body)).toBe(false);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it('the open problem list of this panel closes first: the card stays, also with the focus on the page', () => {
    const { wrapper, finish } = openCard();
    const corner = add(wrapper, `<div ${CONTROL_OPEN_ATTR}=""></div>`);
    const list = add(document.body, `<div><div ${PORTAL_CONTROL_ATTR}=""><button></button></div></div>`);
    expect(escape(document.body)).toBe(true);
    expect(escape(list.querySelector('button')!)).toBe(true);
    expect(finish).not.toHaveBeenCalled();
    // the list closed: the next Esc closes the card
    corner.removeAttribute(CONTROL_OPEN_ATTR);
    list.remove();
    expect(escape(document.body)).toBe(false);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it('a key in a list of any panel is for that list', () => {
    const { finish } = openCard();
    const list = add(document.body, `<div ${PORTAL_CONTROL_ATTR}=""><button></button></div>`);
    expect(escape(list.firstElementChild!)).toBe(true);
    expect(finish).not.toHaveBeenCalled();
  });

  it('a chart with an open tooltip hides the tooltip first', () => {
    const { wrapper, finish } = openCard();
    const chart = add(wrapper, '<div data-tooltip-open="true" tabindex="0"></div>');
    expect(escape(chart)).toBe(true);
    expect(finish).not.toHaveBeenCalled();
  });

  it('listens only while a card is open, and other keys do nothing', () => {
    const closed = openCard({ open: false });
    expect(escape(document.body)).toBe(true);
    expect(closed.finish).not.toHaveBeenCalled();
    closed.unmount();
    const open = openCard();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(open.finish).not.toHaveBeenCalled();
    open.unmount();
    expect(escape(document.body)).toBe(true);
    expect(open.finish).not.toHaveBeenCalled();
  });
});
