import type { FocusMode } from '../types';

/**
 * What a Shift press does in the Hover focus mode `on`, decided when the key goes down: `card` hides the hover cards,
 * `focus` turns the hover focus off for the whole map. Undefined: Shift is up, or the mode is `off`.
 */
export type ShiftKind = 'card' | 'focus' | undefined;

/**
 * The kind of a change of the Shift key. In the mode `on` a key that goes down over an open hover card takes the
 * cards, else it takes the focus; the kind holds until the key goes up. The mode `off` has no kind: there the key
 * itself draws the focus.
 */
export function shiftKindAt(held: boolean, focusMode: FocusMode, hoverOpen: boolean): ShiftKind {
  if (!held || focusMode !== 'on') {
    return undefined;
  }
  return hoverOpen ? 'card' : 'focus';
}

interface ShiftState {
  /** The Hover focus option of now: another mode while the key is down masks the kind. */
  focusMode: FocusMode;
  /** Shift is down. */
  held: boolean;
  /** The kind of the press (`shiftKindAt` at the last change of the key). */
  kind: ShiftKind;
  /** A card with rows or links is pinned. */
  pinned: boolean;
}

export interface ShiftDecision {
  /** The hover card does not show. */
  cardHidden: boolean;
  /** The focus does not show: the panel wrapper gets the hidden mark, and the CSS hides the focus layer. */
  focusHidden: boolean;
  /** A hover or a pin draws the focus. False: the card input gets no focus map and pays for no copies. */
  focusDrawn: boolean;
}

/**
 * What the panel shows for the Shift key.
 *
 * - `on`: Shift over a hover card hides the hover cards and keeps the focus. Shift with no hover card turns the
 *   focus off for the whole map. A pinned card keeps its card and its focus.
 * - `off`: the focus shows only while Shift is held, also for a pinned card. The cards always show.
 */
export function resolveShift({ focusMode, held, kind, pinned }: ShiftState): ShiftDecision {
  if (focusMode === 'off') {
    return { cardHidden: false, focusHidden: !held, focusDrawn: held };
  }
  return { cardHidden: kind === 'card' && !pinned, focusHidden: kind === 'focus' && !pinned, focusDrawn: true };
}
