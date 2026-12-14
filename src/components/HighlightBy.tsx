import React, { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { Button, IconButton, Tooltip, useStyles2, useTheme2 } from '@grafana/ui';
import { findHighlightValue, type HighlightGroup } from '../legend/highlightBy';
import type { HighlightStore } from '../legend/highlightStore';
import { HEADING_HEIGHT, ITEM_HEIGHT } from './highlightListSize';
import { LazyChunk } from './lazyChunk';
import type { ListPlace, ListProps } from './HighlightByList';
import { ROW_SIZE } from './ProblemIcon';

/** Below this panel width in px the trigger shows only its icon, also with a selected value. */
const TEXT_MIN_WIDTH = 160;
/** The panel element (`DrawioMapPanel`): the list stays in its visible part. */
const PANEL = '[data-testid="dmap-panel"]';
/** The smallest list: the heading and one whole value under it. */
const MIN_LIST = HEADING_HEIGHT + ITEM_HEIGHT;
/** Below this room in px under the trigger the list shows too little (the heading and less than three values): it opens above when the room there is larger. */
const MIN_ROOM = HEADING_HEIGHT + 3 * ITEM_HEIGHT;

/**
 * The place of the list for the trigger box `r` in the panel box `panel` (viewport px). The list opens below the
 * trigger and ends 4 px above the visible bottom of the panel, so it does not cover the panel below. When that room
 * is too small, the list opens above the trigger if the room there is larger; it ends 4 px below the visible top of
 * the panel. With no room for the heading and one value on either side, no list opens. The list is never wider than the viewport (`HighlightByList` moves it left to its right edge).
 */
function listPlace(r: DOMRect, panel: DOMRect | undefined): ListPlace {
  const view = window.innerHeight;
  const below = Math.max(0, Math.min(panel?.bottom ?? view, view) - 4 - (r.bottom + 4));
  const above = Math.max(0, r.top - 4 - Math.max(panel?.top ?? 0, 0) - 4);
  const x = Math.max(4, r.left);
  const maxWidth = window.innerWidth - 8;
  return below >= MIN_ROOM || below >= above
    ? { x, top: r.bottom + 4, maxHeight: below, maxWidth }
    : { x, bottom: view - (r.top - 4), maxHeight: above, maxWidth };
}

/** Takes the Tooltip box out of the Tab order: the Grafana Tooltip gives its child `tabIndex` 0. */
const untab = (box: HTMLElement | null) => {
  if (box) {
    box.tabIndex = -1;
  }
};

/** The list of the values: a chunk of its own, loaded at the first open. */
const loadList = () =>
  import(/* webpackChunkName: "highlight-list" */ './HighlightByList').then((m) => ({
    default: m.HighlightByList as React.ComponentType<ListProps>,
  }));

const getStyles = (theme: GrafanaTheme2) => ({
  // The trigger and the Clear button: one unit of the corner row. It takes the width that the row has free, up to
  // the cap of the trigger, and shrinks with the row: a row that wraps gives it a line of its own.
  wrap: css`
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    max-width: 100%;
  `,
  // The 32 px touch target of the corner row. A value longer than the cap or than the free width ends in an
  // ellipsis (the content span of the Button is a flex box: the text needs a box of its own). The cap holds a scoped
  // label with three parents: `rack-14 · site-02 / room-02` is 27 characters.
  // The icon has the 16 px of the zoom buttons (IconButton md); the small Button gives it 14 px.
  // The small Button puts its content at the start, and its natural icon-only width is 24 px: in the 32 px box the
  // icon only would sit 4 px left of the centre. A value fills the box, so the centre changes nothing there.
  trigger: css`
    margin: 0;
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
    max-width: min(48ch, 100%);
    justify-content: center;
    & svg {
      width: 16px;
      height: 16px;
    }
    & > span {
      min-width: 0;
      overflow: hidden;
    }
  `,
  text: css`
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  // the text is over the diagram: it gets the box of the corner buttons
  failed: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    min-height: ${ROW_SIZE}px;
    padding: 0 0 0 ${theme.spacing(1)};
    font-size: ${theme.typography.bodySmall.fontSize};
    background: ${theme.colors.background.primary};
    border: 1px solid ${theme.colors.border.medium};
    border-radius: ${theme.shape.radius.default};
  `,
  clear: css`
    margin: 0;
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
  `,
});

/**
 * The list did not load (the network): a Retry button in its place. Esc on it closes it and gives the focus back to
 * the trigger, as for the list; then the open mark goes, and the next Esc is for a card again. As for the list, a
 * pointer down or a focus outside the control closes it, and a key outside it is not for it.
 */
function ListFailed({
  className,
  retry,
  trigger,
  onClose,
}: {
  className: string;
  retry: () => void;
  trigger: React.RefObject<HTMLButtonElement>;
  onClose: (focusTrigger: boolean) => void;
}) {
  const boxRef = useRef<HTMLSpanElement>(null);
  // A layout effect: the listeners are in place in the commit that shows Retry. A plain effect can run a task later
  // on a slow machine, and a pointer down or a key in that gap would do nothing.
  useLayoutEffect(() => {
    const inside = (t: EventTarget | null) =>
      t instanceof Node && (!!boxRef.current?.contains(t) || !!trigger.current?.contains(t));
    // capture: the key closes this state only, Grafana does not also leave the panel view
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && inside(e.target)) {
        e.stopPropagation();
        onClose(true);
      }
    };
    const onOutside = (e: Event) => {
      if (!inside(e.target)) {
        onClose(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('focusin', onOutside);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('focusin', onOutside);
    };
  }, [trigger, onClose]);
  return (
    <span ref={boxRef} role="status" className={className}>
      The Highlight by list did not load.
      <Button size="sm" variant="secondary" onClick={retry}>
        Retry
      </Button>
    </span>
  );
}

/** The part of the highlight store that the control uses. */
export type SelectionStore = Pick<HighlightStore, 'get' | 'subscribe' | 'setSelection'>;

interface Props {
  /** The values of the stage; the panel mounts the control only when there is one. */
  groups: readonly HighlightGroup[];
  store: SelectionStore;
  /** The panel width in px: a narrow panel gets the icon of the trigger only. */
  width: number;
}

/**
 * The **Highlight by** control of the corner row: a trigger (the eye icon, and the selected value), a list of the values of each
 * entry, and a Clear button while a value is selected. The trigger opens the list with a click, Enter, Space or
 * Arrow down; the list takes the arrows, Home, End, Enter and a type-ahead of the first letters; Esc or Tab closes it
 * and gives the focus back to the trigger. Esc on the trigger or on Clear, with the list closed, clears the selection.
 */
export function HighlightBy({ groups, store, width }: Props) {
  const theme = useTheme2();
  const styles = useStyles2(getStyles);
  const selection = useSyncExternalStore(store.subscribe, () => store.get().selection);
  const value = selection ? findHighlightValue(groups, selection) : undefined;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [place, setPlace] = useState<ListPlace | null>(null);
  const open = place !== null;
  const close = useCallback((focusTrigger: boolean) => {
    setPlace(null);
    if (focusTrigger) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, []);
  const openList = () => {
    const r = triggerRef.current?.getBoundingClientRect();
    const place = r && listPlace(r, triggerRef.current?.closest(PANEL)?.getBoundingClientRect());
    // a panel with no room for the heading and one value opens no list: the focus must not go to a value out of view
    if (place && place.maxHeight >= MIN_LIST) {
      setPlace(place);
    }
  };
  const clear = () => {
    store.setSelection(null);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const narrow = width < TEXT_MIN_WIDTH;
  const label = value ? `Highlight by: ${value.label}` : 'Highlight by';
  const buttonStyle = {
    background: theme.colors.background.primary,
    border: `1px solid ${theme.colors.border.medium}`,
  };
  // While a value is selected, Esc on the trigger or on Clear is for the control, not for a card (OWN_ESCAPE_ATTR).
  // While the list is open, Esc on the trigger closes it, also with no value. The marks are written by name: an
  // object spread costs this view module the inlined helpers.
  const ownEscape = value ? '' : undefined;
  const onEscapeClear = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') {
      return;
    }
    // the list is open but its chunk still loads (the list takes Esc once it shows): Esc closes it
    if (open) {
      e.stopPropagation();
      close(true);
    } else if (value) {
      e.preventDefault();
      e.stopPropagation();
      clear();
    }
  };

  return (
    <span className={styles.wrap} data-testid="dmap-highlight-by">
      {/* The full name, also for a narrow panel (no text) and a long value that the trigger cuts. The tooltip is on a
          box around the trigger: a Button with a tooltip gets the key handlers of the tooltip in place of its own. */}
      <Tooltip ref={untab} content={label} placement="bottom">
        <span className={styles.wrap}>
          <Button
            ref={triggerRef}
            icon="eye"
            size="sm"
            variant="secondary"
            className={styles.trigger}
            style={buttonStyle}
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={open}
            data-testid="dmap-highlight-by-trigger"
            data-dmap-own-escape={value || open ? '' : undefined}
            // CONTROL_OPEN_ATTR: the list is in a portal, the mark tells the card of this panel that it is its own
            data-dmap-control-open={open ? '' : undefined}
            onClick={() => (open ? close(false) : openList())}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && !open) {
                e.preventDefault();
                openList();
                return;
              }
              onEscapeClear(e);
            }}
          >
            {/* no selection: the icon only, as the zoom buttons; the tooltip and the accessible name tell what it is */}
            {value && !narrow ? <span className={styles.text}>{value.label}</span> : null}
          </Button>
        </span>
      </Tooltip>
      {value ? (
        // the same box as the trigger: an IconButton with a tooltip gets the key handlers of the tooltip
        <Tooltip ref={untab} content="Clear highlight" placement="bottom">
          <span className={styles.wrap}>
            <IconButton
              name="times"
              size="md"
              aria-label="Clear highlight"
              className={styles.clear}
              style={buttonStyle}
              data-testid="dmap-highlight-by-clear"
              data-dmap-own-escape={ownEscape}
              onClick={clear}
              onKeyDown={onEscapeClear}
            />
          </span>
        </Tooltip>
      ) : null}
      {place ? (
        <LazyChunk
          load={loadList}
          props={{ groups, value, place, trigger: triggerRef, store, onClose: close }}
          fallback={null}
          failed={(retry) => (
            <ListFailed className={styles.failed} retry={retry} trigger={triggerRef} onClose={close} />
          )}
        />
      ) : null}
    </span>
  );
}
