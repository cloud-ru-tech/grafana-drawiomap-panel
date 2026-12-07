import { describe, expect, it } from 'vitest';
import type { FocusMode } from '../types';
import { resolveShift, shiftKindAt } from './shiftMode';

/** The decision for a Shift state that started with the hover card open or closed. */
function decide(focusMode: FocusMode, held: boolean, hoverOpen: boolean, pinned: boolean) {
  return resolveShift({ focusMode, held, kind: shiftKindAt(held, focusMode, hoverOpen), pinned });
}

describe('shiftKindAt', () => {
  it('takes the cards over an open hover card and the focus with none (mode on)', () => {
    expect(shiftKindAt(true, 'on', true)).toBe('card');
    expect(shiftKindAt(true, 'on', false)).toBe('focus');
  });
  it('has no kind while the key is up, and none in the mode off', () => {
    expect(shiftKindAt(false, 'on', true)).toBeUndefined();
    expect(shiftKindAt(false, 'on', false)).toBeUndefined();
    expect(shiftKindAt(true, 'off', true)).toBeUndefined();
    expect(shiftKindAt(true, 'off', false)).toBeUndefined();
    expect(shiftKindAt(false, 'off', true)).toBeUndefined();
  });
});

describe('resolveShift', () => {
  const SHOWN = { cardHidden: false, focusHidden: false, focusDrawn: true };

  describe('Hover focus on', () => {
    it('Shift up: the card and the focus show, pinned or not', () => {
      for (const hoverOpen of [true, false]) {
        for (const pinned of [true, false]) {
          expect(decide('on', false, hoverOpen, pinned)).toEqual(SHOWN);
        }
      }
    });
    it('Shift down over a hover card hides the hover card and keeps the focus', () => {
      expect(decide('on', true, true, false)).toEqual({ cardHidden: true, focusHidden: false, focusDrawn: true });
    });
    it('Shift down with no hover card hides the focus and keeps the cards', () => {
      expect(decide('on', true, false, false)).toEqual({ cardHidden: false, focusHidden: true, focusDrawn: true });
    });
    it('a pinned card keeps its card and its focus, whatever Shift took', () => {
      expect(decide('on', true, true, true)).toEqual(SHOWN);
      expect(decide('on', true, false, true)).toEqual(SHOWN);
    });
    it('the kind holds while the key is down: a hover card that opens later stays hidden or shown as at the press', () => {
      // the press took the focus; a pin during the press gives the focus back, its close hides it again
      expect(resolveShift({ focusMode: 'on', held: true, kind: 'focus', pinned: true })).toEqual(SHOWN);
      expect(resolveShift({ focusMode: 'on', held: true, kind: 'focus', pinned: false }).focusHidden).toBe(true);
      // the press took the cards; the pointer moves to another cell with Shift down
      expect(resolveShift({ focusMode: 'on', held: true, kind: 'card', pinned: false }).cardHidden).toBe(true);
    });
  });

  describe('Hover focus off', () => {
    it('Shift up: no focus is drawn and the wrapper hides it; the cards show', () => {
      for (const hoverOpen of [true, false]) {
        for (const pinned of [true, false]) {
          expect(decide('off', false, hoverOpen, pinned)).toEqual({
            cardHidden: false,
            focusHidden: true,
            focusDrawn: false,
          });
        }
      }
    });
    it('Shift down draws the focus, also for a pinned card, and never hides a card', () => {
      for (const hoverOpen of [true, false]) {
        for (const pinned of [true, false]) {
          expect(decide('off', true, hoverOpen, pinned)).toEqual(SHOWN);
        }
      }
    });
    it('a kind of the mode on does not apply after a change of the option while Shift is down', () => {
      expect(resolveShift({ focusMode: 'off', held: true, kind: 'card', pinned: false })).toEqual(SHOWN);
      expect(resolveShift({ focusMode: 'off', held: true, kind: 'focus', pinned: false })).toEqual(SHOWN);
    });
  });

  it('a change to the mode on while Shift is down has no kind yet: nothing hides until the next press', () => {
    expect(resolveShift({ focusMode: 'on', held: true, kind: undefined, pinned: false })).toEqual(SHOWN);
  });
});
