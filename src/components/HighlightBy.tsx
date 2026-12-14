import React, { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { Button, IconButton, Tooltip, useStyles2, useTheme2 } from '@grafana/ui';
import { findHighlightValue, type HighlightGroup } from '../legend/highlightBy';
import type { HighlightStore } from '../legend/highlightStore';
import { LazyChunk } from './lazyChunk';
import type { ListPlace, ListProps } from './HighlightByList';
import { ROW_SIZE } from './ProblemIcon';

/** Below this panel width in px the trigger shows only its icon. */
const TEXT_MIN_WIDTH = 160;
/** The panel element (`DrawioMapPanel`): the list stays in its visible part. */
const PANEL = '[data-testid="dmap-panel"]';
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
  trigger: css`
    margin: 0;
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
    max-width: min(48ch, 100%);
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
  clear: css`
    margin: 0;
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
  `,
});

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
 * The **Highlight by** control of the corner row: a trigger with the selected value, a list of the values of each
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
    const y = (r?.bottom ?? 0) + 4;
    // The list ends at the visible bottom of the panel, 4 px above it: it scrolls inside the panel, and never covers
    // the panel below. No minimum: a low panel gets a short list.
    const panel = triggerRef.current?.closest(PANEL)?.getBoundingClientRect();
    const bottom = Math.min(panel?.bottom ?? Infinity, window.innerHeight) - 4;
    setPlace({ x: r?.left ?? 0, y, maxHeight: Math.max(0, bottom - y) });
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
  // While a value is selected, Esc on the trigger or on Clear is for the control, not for the card of the panel
  // (OWN_ESCAPE_ATTR). The marks are written by name: an object spread costs this view module the inlined helpers.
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
            data-dmap-own-escape={ownEscape}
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
            {narrow ? null : <span className={styles.text}>{value ? value.label : 'Highlight'}</span>}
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
            // the list did not load (the network): a press on the trigger tries again
            <span role="status">
              <Button size="sm" variant="secondary" onClick={retry}>
                Retry the list
              </Button>
            </span>
          )}
        />
      ) : null}
    </span>
  );
}
