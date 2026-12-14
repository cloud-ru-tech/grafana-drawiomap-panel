import React, { useId, useLayoutEffect, useRef, type RefObject } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { Menu, useStyles2 } from '@grafana/ui';
import type { HighlightGroup, HighlightValue } from '../legend/highlightBy';
import type { HighlightStore } from '../legend/highlightStore';
import { PORTAL_CONTROL_ATTR } from '../visuals/ChartHover';
import { SandboxPortal } from '../util/sandboxHost';
import { HEADING_HEIGHT } from './highlightListSize';

/** The time in ms after the last key that ends a type-ahead text. */
const TYPE_AHEAD_MS = 600;

const getStyles = (theme: GrafanaTheme2) => ({
  // The list is in a portal at the place of the trigger: the heading on top, the values below it. Only the values
  // scroll: a focused value is never under the heading.
  list: css`
    position: fixed;
    z-index: ${theme.zIndex.tooltip};
    display: flex;
    flex-direction: column;
    overflow: hidden;
    pointer-events: auto;
    border-radius: ${theme.shape.radius.default};
    box-shadow: ${theme.shadows.z3};
    background: ${theme.colors.background.elevated};
  `,
  // The name of the list. It is not a value. Its fixed height is the one that the control reserves.
  heading: css`
    flex: none;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    height: ${HEADING_HEIGHT}px;
    padding: 0 ${theme.spacing(1.5)};
    font-size: ${theme.typography.bodySmall.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
    color: ${theme.colors.text.primary};
    border-bottom: 1px solid ${theme.colors.border.weak};
  `,
  body: css`
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
  `,
});

/** The place of the list in viewport px: below the trigger (`top`) or above it (`bottom`), and its highest size. */
export interface ListPlace {
  x: number;
  /** The top of a list below the trigger. */
  top?: number;
  /** The distance from the bottom of the viewport of a list above the trigger. */
  bottom?: number;
  maxHeight: number;
  maxWidth: number;
}

export interface ListProps {
  groups: readonly HighlightGroup[];
  /** The selected value: the list opens on it. */
  value: HighlightValue | undefined;
  place: ListPlace;
  /** The trigger: a pointer or the focus on it is not outside the list. */
  trigger: RefObject<HTMLButtonElement>;
  store: Pick<HighlightStore, 'setSelection'>;
  /** Closes the list; true gives the focus back to the trigger. */
  onClose: (focusTrigger: boolean) => void;
}

/**
 * The list of the **Highlight by** control (`HighlightBy`), in a chunk of its own: the values of each entry in a
 * Grafana `Menu`, one group for each entry, below the heading "Highlight by" (the name of the menu). The list opens on the selected value. The menu takes the arrows, Home, End
 * and Enter; the first letters of a value go to it (type-ahead). Esc or Tab closes the list and gives the focus back
 * to the trigger; a pointer down or a focus outside, a scroll of the page or a resize close it.
 */
export function HighlightByList({ groups, value, place, trigger, store, onClose }: ListProps) {
  const styles = useStyles2(getStyles);
  const listRef = useRef<HTMLDivElement>(null);
  const headingId = useId();

  // A layout effect: the listeners are in place in the commit that shows the list. A plain effect can run a task
  // later on a slow machine, and a pointer down outside in that gap would not close the list.
  useLayoutEffect(() => {
    const inside = (t: EventTarget | null) =>
      t instanceof Node && (!!listRef.current?.contains(t) || !!trigger.current?.contains(t));
    // capture: the key closes the list only, Grafana does not also leave the panel view
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose(true);
      }
    };
    const onDown = (e: PointerEvent) => {
      if (!inside(e.target)) {
        onClose(false);
      }
    };
    // the list has the place of the trigger at the open: a scroll of the page or a resize moves the trigger
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && listRef.current?.contains(e.target))) {
        onClose(false);
      }
    };
    const onResize = () => onClose(false);
    const onFocusIn = (e: FocusEvent) => {
      if (!inside(e.target)) {
        onClose(false);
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
  }, [trigger, onClose]);

  // a list wider than the room right of the trigger moves left, to 4 px inside the viewport
  useLayoutEffect(() => {
    const box = listRef.current;
    if (box) {
      box.style.left = `${Math.max(4, Math.min(place.x, window.innerWidth - 4 - box.offsetWidth))}px`;
    }
  }, [place]);

  const order = groups.flatMap((g) => g.values);
  const focusItem = useRef<(index: number) => void>(() => {});
  const typed = useRef({ text: '', at: 0 });
  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    const now = Date.now();
    const more = now - typed.current.at < TYPE_AHEAD_MS && typed.current.text !== '';
    // Space with no typed text activates the item (a button); in a type-ahead it is a letter and never selects
    if (e.key === ' ' && !more) {
      return;
    }
    e.preventDefault();
    typed.current = { text: (more ? typed.current.text : '') + e.key.toLowerCase(), at: now };
    const text = typed.current.text;
    const items = Array.from(listRef.current?.querySelectorAll('[data-role="menuitem"]') ?? []);
    const current = items.findIndex((item) => item === document.activeElement);
    // one letter goes on to the next value with it; more letters stay on the current value while it still matches
    const start = text.length === 1 ? current + 1 : Math.max(current, 0);
    for (let step = 0; step < items.length; step++) {
      const i = (start + step) % items.length;
      if ((items[i].textContent ?? '').trim().toLowerCase().startsWith(text)) {
        focusItem.current(i);
        return;
      }
    }
  };

  return (
    <SandboxPortal>
      <div
        ref={listRef}
        className={styles.list}
        style={{
          left: place.x,
          top: place.top,
          bottom: place.bottom,
          maxHeight: place.maxHeight,
          maxWidth: place.maxWidth,
        }}
        data-testid="dmap-highlight-by-list"
        // a pointer or a key in the list is not for the card or the stage
        {...{ [PORTAL_CONTROL_ATTR]: '' }}
      >
        {/* outside the menu: the menu has items and groups only; the heading is its name */}
        <div id={headingId} className={styles.heading}>
          Highlight by
        </div>
        <div className={styles.body}>
          <Menu
            aria-labelledby={headingId}
            onOpen={(focusOn) => {
              focusItem.current = focusOn;
              focusOn(Math.max(value ? order.indexOf(value) : 0, 0));
            }}
            onClose={() => onClose(true)}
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
                      onClose(true);
                    }}
                  />
                ))}
              </Menu.Group>
            ))}
          </Menu>
        </div>
      </div>
    </SandboxPortal>
  );
}
