import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { css, cx } from '@emotion/css';
import { colorManipulator, type GrafanaTheme2 } from '@grafana/data';
import { Icon, useStyles2, useTheme2 } from '@grafana/ui';
import { SandboxPortal } from '../util/sandboxHost';
import { inPortalControl, TooltipBox } from '../visuals/ChartHover';
import { getTipStyles, useAnchoredTip } from './anchoredTip';
import { ProblemList } from './ProblemList';
import { problemColor, worstSeverity, type ProblemItem } from '../problems/types';
import { CONTROL_OPEN_ATTR } from '../interact/useCardState';
import { problemLit, type ProblemHighlight } from '../legend/highlightStore';

/** Height in px of every item in the top-left row (32 px touch target). */
export const ROW_SIZE = 32;

// One problem short line per row in the hover tooltip.
const getTipLineStyles = (theme: GrafanaTheme2) => ({
  line: css`
    display: flex;
    align-items: flex-start;
    gap: ${theme.spacing(0.75)};
    overflow-wrap: anywhere;
    & + & {
      margin-top: ${theme.spacing(0.5)};
      padding-top: ${theme.spacing(0.5)};
      border-top: 1px solid ${theme.colors.border.medium};
    }
  `,
  dot: css`
    flex: none;
    width: 7px;
    height: 7px;
    margin-top: 5px;
    border-radius: 50%;
  `,
});

// The pinned list: the look of the tooltip, but it takes the pointer, and a long list scrolls.
const getPinnedStyles = (theme: GrafanaTheme2) => ({
  box: css`
    pointer-events: auto;
    max-width: 420px;
    max-height: 60vh;
    overflow-y: auto;
  `,
  /*
   * A row with cells has the pointer or the focus: the lit cells under the list show through. A halo in the colour of
   * the list keeps the text readable on the diagram. The fade comes in a short time and goes at once.
   */
  faded: css`
    background: ${colorManipulator.alpha(theme.components.tooltip.background, 0.2)};
    box-shadow: none;
    text-shadow:
      0 0 2px ${theme.components.tooltip.background},
      0 0 4px ${theme.components.tooltip.background},
      0 0 6px ${theme.components.tooltip.background};
    transition:
      background-color 120ms ease-out,
      box-shadow 120ms ease-out;
    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  `,
  problemButton: css`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: ${theme.spacing(0.5)};
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
    padding: 0 ${theme.spacing(0.75)};
    margin: 0;
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.primary};
    border: 1px solid ${theme.colors.border.medium};
    font-size: ${theme.typography.bodySmall.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
    font-variant-numeric: tabular-nums;
    line-height: 1;
    cursor: pointer;
    &:hover {
      background: ${theme.colors.action.hover};
    }
    &:focus-visible {
      outline: 2px solid ${theme.colors.primary.main};
      outline-offset: 1px;
    }
  `,
});

const noSubscribe = () => () => {};
const notLit = () => false;

/** The class of the pinned list while a row with cells lights them (the list fades). */
export const LIST_FADED = 'dmap-problem-list-faded';

interface Props {
  /**
   * The problems of the icon, each with the cells that it is about. Mount the icon only while there are problems: a
   * refresh with no problems unmounts it, so its tooltip and its list do not come back with the next problem.
   */
  problems: readonly ProblemItem[];
  /** The resolved Stale colour of the panel, used when the worst problem severity is stale. */
  staleColor?: string;
  /** The highlight light of the rows of the pinned list: a row with cells lights them on the map. */
  light?: ProblemHighlight;
}

/**
 * The problem icon of the corner row: a warning triangle with the count, in the colour of the worst severity. The
 * pointer or the focus shows one short line for each problem; a click, a tap or Enter pins the problem list. Esc, a
 * pointer down outside, a scroll, a resize or a focus outside closes the list. While a row of the list lights its
 * cells, the list fades.
 */
export function ProblemIcon({ problems, staleColor, light }: Props) {
  const theme = useTheme2();
  const tipStyles = useStyles2(getTipStyles);
  const tipLineStyles = useStyles2(getTipLineStyles);
  const iconRef = useRef<HTMLButtonElement>(null);
  const pinnedStyles = useStyles2(getPinnedStyles);
  const { id: tipId, tip, props: tipProps, hide: hideTip } = useAnchoredTip(iconRef);
  // A click, a tap or Enter on the problem icon pins the problem list, with details on demand.
  const [pinned, setPinned] = useState<{ x: number; y: number; height: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // a row with cells lights them: the list fades so that the cells under it show; a row with no cells does not fade it
  const faded = useSyncExternalStore(light?.subscribe ?? noSubscribe, light ? () => problemLit(light.get()) : notLit);
  const closeList = useCallback((focusIcon: boolean) => {
    setPinned(null);
    if (focusIcon) {
      iconRef.current?.focus({ preventScroll: true });
    }
  }, []);
  const openList = () => {
    hideTip();
    const r = iconRef.current?.getBoundingClientRect();
    setPinned(r ? { x: r.right, y: r.top, height: r.height } : { x: 0, y: 0, height: 0 });
  };
  // Esc, a pointer down outside the list and the icon, or a scroll of the page (the list has a fixed place) close it.
  const isPinned = pinned !== null;
  useEffect(() => {
    if (!isPinned) {
      return;
    }
    listRef.current?.focus({ preventScroll: true });
    // the list box (its padding and its scrollbar too) is a portal control
    const inside = (t: EventTarget | null) =>
      inPortalControl(t) || (t instanceof Node && !!iconRef.current?.contains(t));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeList(true);
      }
    };
    const onDown = (e: PointerEvent) => {
      if (!inside(e.target)) {
        closeList(false);
      }
    };
    const onScroll = (e: Event) => {
      if (!inPortalControl(e.target)) {
        closeList(false);
      }
    };
    // the list has the place of the icon at the click: a new size of the window moves the icon
    const onResize = () => closeList(false);
    // Tab out of the list (not to the icon) closes it
    const onFocusIn = (e: FocusEvent) => {
      if (!inside(e.target)) {
        closeList(false);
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
  }, [isPinned, closeList]);

  const severity = worstSeverity(problems);
  const iconColor = problemColor(severity, theme, staleColor);
  // the colour of the icon is the worst severity: the name says it too, for a reader that does not see the colour
  const problemLabel = `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}, worst: ${severity}`;
  const iconProps = {
    ...tipProps,
    'aria-label': problemLabel,
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': isPinned,
    onPointerEnter: (e: React.PointerEvent) => {
      if (!isPinned) {
        tipProps.onPointerEnter(e);
      }
    },
    onFocus: (e: React.FocusEvent) => {
      if (!isPinned) {
        tipProps.onFocus(e);
      }
    },
    onClick: () => (isPinned ? closeList(false) : openList()),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (isPinned) {
          closeList(true);
        } else {
          openList();
        }
        return;
      }
      tipProps.onKeyDown(e);
    },
  };

  return (
    <>
      <button
        type="button"
        ref={iconRef}
        className={pinnedStyles.problemButton}
        style={{ color: iconColor }}
        data-testid="dmap-problem-icon"
        data-dmap-severity={severity}
        // the pinned list is in a portal: the mark tells the card of this panel that the open list is its own
        {...{ [CONTROL_OPEN_ATTR]: isPinned ? '' : undefined }}
        {...iconProps}
      >
        <Icon name="exclamation-triangle" size="sm" aria-hidden="true" />
        <span>{problems.length}</span>
      </button>
      {pinned ? (
        <SandboxPortal>
          <TooltipBox
            x={pinned.x}
            y={pinned.y}
            anchorHeight={pinned.height}
            live={false}
            className={cx(tipStyles.tip, pinnedStyles.box, faded && [pinnedStyles.faded, LIST_FADED])}
            testId="dmap-problem-list"
            control
          >
            <div ref={listRef} role="dialog" aria-labelledby={`${tipId}-list`} tabIndex={-1}>
              <ProblemList
                problems={problems}
                headingId={`${tipId}-list`}
                onClose={() => closeList(true)}
                staleColor={staleColor}
                light={light}
              />
            </div>
          </TooltipBox>
        </SandboxPortal>
      ) : null}
      {tip && !pinned ? (
        <SandboxPortal>
          <TooltipBox
            x={tip.x}
            y={tip.y}
            anchorHeight={tip.height}
            live={false}
            className={tipStyles.tip}
            id={tipId}
            testId="dmap-problem-tooltip"
          >
            {(() => {
              const seen = new Map<string, number>();
              return problems.map((problem) => {
                const count = seen.get(problem.key) ?? 0;
                seen.set(problem.key, count + 1);
                const rowKey = count ? `${problem.key}\n${count}` : problem.key;
                return (
                  <div key={rowKey} className={tipLineStyles.line}>
                    <span
                      className={tipLineStyles.dot}
                      style={{ background: problemColor(problem.severity, theme, staleColor) }}
                      aria-hidden="true"
                    />
                    <span>{problem.summary}</span>
                  </div>
                );
              });
            })()}
          </TooltipBox>
        </SandboxPortal>
      ) : null}
    </>
  );
}
