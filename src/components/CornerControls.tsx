import React, {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { css, cx } from '@emotion/css';
import { colorManipulator, type GrafanaTheme2 } from '@grafana/data';
import { Button, Icon, IconButton, useStyles2, useTheme2 } from '@grafana/ui';
import { SandboxPortal } from '../util/sandboxHost';
import { inPortalControl, TooltipBox } from '../visuals/ChartHover';
import { getTipStyles, useAnchoredTip } from './anchoredTip';
import { ProblemList } from './ProblemList';
import { problemColor, worstSeverity, type ProblemItem } from '../problems/problems';
import { followTop } from '../util/followViewport';
import { CONTROL_OPEN_ATTR } from '../interact/useCardState';
import { problemLit, type ProblemHighlight } from '../legend/highlightStore';

/** Height in px of every item in the top-left row (32 px touch target). */
const ROW_SIZE = 32;

/** Below this panel width in px the "Edit bindings" button shows only its icon: the text does not fit. */
export const EDIT_TEXT_MIN_WIDTH = 160;

/** The height of the top-left row: 32 px when any item shows, 0 when the row is empty. */
export const cornerRowHeight = (buttons: boolean, problems: number) => (buttons || problems > 0 ? ROW_SIZE : 0);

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

const styles = {
  // The top-left stack: the reset button, the problem icon and the edit buttons in one row.
  // The top-right corner is free: Grafana puts its panel menu button there.
  corner: css`
    position: absolute;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    max-width: calc(100% - 8px);
    /* above the legend (z-index 1): if the user drags the legend onto the icon, the icon stays on top */
    z-index: 2;
    /* The empty space beside the row is part of the diagram: only the row and the legend catch the pointer. */
    pointer-events: none;
  `,
  // On a narrow panel the row wraps: the "Edit bindings" button goes to the next line, it never leaves the panel.
  cornerRow: css`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    pointer-events: auto;
  `,
  // 32 px: a touch target for a finger
  reset: css`
    margin: 0;
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
    border-radius: 4px;
  `,
  // the text button keeps the 32 px touch target of the reset button
  edit: css`
    margin: 0;
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
    white-space: nowrap;
  `,
};

interface Props {
  /** The live view differs from the configured view: the reset button shows. */
  zoomed: boolean;
  /** Panel edit: the "Edit bindings" button shows. */
  editing: boolean;
  /** The panel width in px: a narrow panel (a phone in panel edit) gets the icon of the button only. */
  width: number;
  /** The problems of the problem icon, each with the cells that it is about. */
  problems: readonly ProblemItem[];
  /** The resolved Stale colour of the panel, used when the worst problem severity is stale. */
  staleColor?: string;
  /** The highlight light of the rows of the pinned list: a row with cells lights them on the map. */
  light?: ProblemHighlight;
  onReset: () => void;
  onEditBindings: () => void;
  /** The drawn height of the row in px, also when it wraps to more lines; 0 when there is no row or no layout. */
  onRowHeight: (height: number) => void;
  /** Dashboard edit: the whole grid rows of free space below the diagram that the fit can take; 0 shows nothing. */
  fitRows?: number;
  /** Writes the lower height to the dashboard grid. */
  onFitHeight?: () => void;
}

/** The top-left row holds the reset button, the problem icon and, in panel edit, the "Edit bindings" button. */
export const CornerControls = forwardRef<HTMLDivElement, Props>(function CornerControls(
  {
    zoomed,
    editing,
    width,
    problems,
    staleColor,
    light,
    onReset,
    onEditBindings,
    onRowHeight,
    fitRows = 0,
    onFitHeight,
  },
  ref
) {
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
  // a refresh with no problems removes the icon: its tooltip and its list must not come back with the next problem
  const hasProblems = problems.length > 0;
  useEffect(() => {
    if (!hasProblems) {
      hideTip();
      setPinned(null);
    }
  }, [hasProblems, hideTip]);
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

  const severity = hasProblems ? worstSeverity(problems) : 'stale';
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
  const showRow = !!(zoomed || hasProblems || editing || fitRows > 0);
  const fitText = `${fitRows} free row${fitRows > 1 ? 's' : ''} in the panel`;
  const rowRef = useRef<HTMLDivElement>(null);
  // A wrapped row is higher than `cornerRowHeight`: the legend below the row reads the drawn height.
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!showRow || !row) {
      return;
    }
    // the first height before the paint, so the legend does not start at the old place for one frame
    onRowHeight(row.offsetHeight);
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => onRowHeight(row.offsetHeight));
    observer?.observe(row);
    return () => {
      observer?.disconnect();
      onRowHeight(0);
    };
  }, [showRow, onRowHeight]);
  const buttonStyle = {
    background: theme.colors.background.primary,
    border: `1px solid ${theme.colors.border.medium}`,
  };
  return (
    <div
      ref={ref}
      className={styles.corner}
      // the row stays in the visible part of a panel that is scrolled partly out of view
      style={{ left: 4, top: 4, maxHeight: 'calc(100% - 8px)', translate: followTop }}
      data-testid="dmap-corner"
      // the pinned list is in a portal: the mark tells the card of this panel that the open list is its own
      {...{ [CONTROL_OPEN_ATTR]: isPinned && hasProblems ? '' : undefined }}
    >
      {showRow ? (
        <div ref={rowRef} className={styles.cornerRow} data-testid="dmap-corner-row">
          {zoomed ? (
            <IconButton
              name="search-minus"
              size="lg"
              tooltip="Reset zoom"
              tooltipPlacement="right"
              className={styles.reset}
              style={buttonStyle}
              data-testid="dmap-reset-zoom"
              onClick={onReset}
            />
          ) : null}
          {hasProblems ? (
            <button
              type="button"
              ref={iconRef}
              className={pinnedStyles.problemButton}
              style={{ color: iconColor }}
              data-testid="dmap-problem-icon"
              data-dmap-severity={severity}
              {...iconProps}
            >
              <Icon name="exclamation-triangle" size="sm" aria-hidden="true" />
              <span>{problems.length}</span>
            </button>
          ) : null}
          {editing ? (
            <Button
              icon="link"
              size="sm"
              variant="secondary"
              className={styles.edit}
              style={buttonStyle}
              aria-label="Edit bindings"
              tooltip={width < EDIT_TEXT_MIN_WIDTH ? 'Edit bindings' : undefined}
              data-testid="dmap-edit-bindings"
              onClick={onEditBindings}
            >
              {width < EDIT_TEXT_MIN_WIDTH ? null : 'Edit bindings'}
            </Button>
          ) : null}
          {fitRows > 0 && onFitHeight ? (
            <Button
              icon="arrows-v"
              size="sm"
              variant="secondary"
              className={styles.edit}
              style={buttonStyle}
              tooltip={`${fitText}: make the panel ${fitRows} row${fitRows > 1 ? 's' : ''} lower`}
              data-testid="dmap-fit-height"
              onClick={onFitHeight}
            >
              {width < EDIT_TEXT_MIN_WIDTH ? null : 'Fit height'}
            </Button>
          ) : null}
        </div>
      ) : null}
      {pinned && hasProblems ? (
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
      {tip && !pinned && hasProblems ? (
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
    </div>
  );
});
