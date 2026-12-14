import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { Button, IconButton, Menu, useStyles2, useTheme2 } from '@grafana/ui';
import { findHighlightValue, type HighlightGroup } from '../legend/highlightBy';
import type { HighlightStore } from '../legend/highlightStore';
import { SandboxPortal } from '../util/sandboxHost';
import { ROW_SIZE } from './ProblemIcon';

/** Below this panel width in px the trigger shows only its icon. */
const TEXT_MIN_WIDTH = 160;
/** The list is never lower than this, in px, also on a low panel: a few items show. */
const MIN_LIST_HEIGHT = 96;
/** The time in ms after the last key that ends a type-ahead text. */
const TYPE_AHEAD_MS = 600;

const getStyles = (theme: GrafanaTheme2) => ({
  // the trigger and the Clear button: one unit of the corner row
  wrap: css`
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
  `,
  // the 32 px touch target of the corner row; a long value ends in an ellipsis
  trigger: css`
    margin: 0;
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
    max-width: 22ch;
    & > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `,
  clear: css`
    margin: 0;
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
  `,
  // The list is in a portal at the place of the trigger. A long list scrolls in it.
  list: css`
    position: fixed;
    z-index: ${theme.zIndex.tooltip};
    overflow-y: auto;
    pointer-events: auto;
    border-radius: ${theme.shape.radius.default};
    box-shadow: ${theme.shadows.z3};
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
  /** The panel height in px: the list is not higher. */
  height: number;
}

/**
 * The **Highlight by** control of the corner row: a trigger with the selected value, a list of the values of each
 * entry, and a Clear button while a value is selected. The trigger opens the list with a click, Enter, Space or
 * Arrow down; the list takes the arrows, Home, End, Enter and a type-ahead of the first letters; Esc or Tab closes it
 * and gives the focus back to the trigger. Esc on the trigger or on Clear, with the list closed, clears the selection.
 */
export function HighlightBy({ groups, store, width, height }: Props) {
  const theme = useTheme2();
  const styles = useStyles2(getStyles);
  const selection = useSyncExternalStore(store.subscribe, () => store.get().selection);
  const value = selection ? findHighlightValue(groups, selection) : undefined;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ x: number; y: number; maxHeight: number } | null>(null);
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
    const room = (typeof window === 'undefined' ? height : window.innerHeight) - y - 8;
    setPlace({ x: r?.left ?? 0, y, maxHeight: Math.max(MIN_LIST_HEIGHT, Math.min(height, room)) });
  };
  const clear = () => {
    store.setSelection(null);
    triggerRef.current?.focus({ preventScroll: true });
  };

  // Esc, a pointer down outside, a scroll of the page, a resize or a focus outside close the list.
  useEffect(() => {
    if (!open) {
      return;
    }
    const inside = (t: EventTarget | null) =>
      t instanceof Node && (!!listRef.current?.contains(t) || !!triggerRef.current?.contains(t));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close(true);
      }
    };
    const onDown = (e: PointerEvent) => {
      if (!inside(e.target)) {
        close(false);
      }
    };
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && listRef.current?.contains(e.target))) {
        close(false);
      }
    };
    const onResize = () => close(false);
    const onFocusIn = (e: FocusEvent) => {
      if (!inside(e.target)) {
        close(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, close]);

  // the items in list order, for the first focus and the type-ahead
  const items = groups.flatMap((g) => g.values.map((v) => ({ entry: g.entry, value: v })));
  const activeIndex = value ? items.findIndex((item) => item.value === value) : -1;
  const focusItem = useRef<(index: number) => void>(() => {});
  const typed = useRef({ text: '', at: 0 });
  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    const now = Date.now();
    const repeat = now - typed.current.at < TYPE_AHEAD_MS;
    typed.current = { text: (repeat ? typed.current.text : '') + e.key.toLowerCase(), at: now };
    const nodes = Array.from(listRef.current?.querySelectorAll('[data-role="menuitem"]') ?? []);
    const current = nodes.findIndex((n) => n === document.activeElement);
    const text = typed.current.text;
    // one letter goes on to the next match; more letters stay on the current item while it still matches
    const start = text.length === 1 ? current + 1 : Math.max(current, 0);
    for (let step = 0; step < nodes.length; step++) {
      const i = (start + step) % nodes.length;
      if ((nodes[i].textContent ?? '').trim().toLowerCase().startsWith(text)) {
        e.preventDefault();
        focusItem.current(i);
        return;
      }
    }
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
    if (e.key === 'Escape' && !open && value) {
      e.preventDefault();
      e.stopPropagation();
      clear();
    }
  };

  return (
    <span className={styles.wrap} data-testid="dmap-highlight-by">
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
        tooltip={narrow ? label : undefined}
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
        {narrow ? null : value ? value.label : 'Highlight'}
      </Button>
      {value ? (
        <IconButton
          name="times"
          size="md"
          tooltip="Clear highlight"
          tooltipPlacement="bottom"
          className={styles.clear}
          style={buttonStyle}
          data-testid="dmap-highlight-by-clear"
          data-dmap-own-escape={ownEscape}
          onClick={clear}
          onKeyDown={onEscapeClear}
        />
      ) : null}
      {place ? (
        <SandboxPortal>
          <div
            ref={listRef}
            className={styles.list}
            style={{ left: place.x, top: place.y, maxHeight: place.maxHeight }}
            data-testid="dmap-highlight-by-list"
            // PORTAL_CONTROL_ATTR: a pointer or a key in the list is not for the card or the stage
            data-dmap-control=""
          >
            <Menu
              ariaLabel="Highlight by"
              onOpen={(focusOn) => {
                focusItem.current = focusOn;
                focusOn(Math.max(activeIndex, 0));
              }}
              onClose={() => close(true)}
              onKeyDown={onListKey}
            >
              {groups.map((g) => (
                <Menu.Group key={g.entry} label={g.entry}>
                  {g.values.map((v) => (
                    <Menu.Item
                      key={v.key}
                      label={v.label}
                      role="menuitemradio"
                      ariaChecked={v === value}
                      active={v === value}
                      onClick={() => {
                        store.setSelection({ entry: g.entry, key: v.key });
                        close(true);
                      }}
                    />
                  ))}
                </Menu.Group>
              ))}
            </Menu>
          </div>
        </SandboxPortal>
      ) : null}
    </span>
  );
}
