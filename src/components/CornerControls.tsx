import React, { forwardRef, useLayoutEffect, useRef } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { Button, IconButton, useStyles2, useTheme2 } from '@grafana/ui';
import type { ProblemItem } from '../problems/types';
import { followTop } from '../util/followViewport';
import type { ProblemHighlight } from '../legend/highlightStore';
import type { HighlightGroup } from '../legend/highlightBy';
import { HighlightBy, type SelectionStore } from './HighlightBy';
import { ProblemIcon, ROW_SIZE } from './ProblemIcon';

export { LIST_FADED } from './ProblemIcon';

/** Below this panel width in px the "Edit bindings" button shows only its icon: the text does not fit. */
export const EDIT_TEXT_MIN_WIDTH = 160;

/** The height of the top-left row: 32 px when any item shows, 0 when the row is empty. */
export const cornerRowHeight = (buttons: boolean, problems: number) => (buttons || problems > 0 ? ROW_SIZE : 0);

const getStyles = (theme: GrafanaTheme2) => ({
  // The top-left stack: the zoom group, the problem icon and the edit buttons in one row.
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
  // Compact segmented group for Zoom in (+), Zoom out (−), and Reset zoom (when zoomed).
  zoomGroup: css`
    display: inline-flex;
    align-items: center;
  `,
  // 32 px: matches ProblemIcon and Edit bindings to the pixel while keeping a 32 px touch target
  zoomButton: css`
    box-sizing: border-box;
    margin: 0;
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
    background: ${theme.colors.background.primary};
    border: 1px solid ${theme.colors.border.medium};
    border-radius: 0;
    &::before {
      display: none;
    }
    &:first-child {
      border-top-left-radius: ${theme.shape.radius.default};
      border-bottom-left-radius: ${theme.shape.radius.default};
    }
    &:last-child {
      border-top-right-radius: ${theme.shape.radius.default};
      border-bottom-right-radius: ${theme.shape.radius.default};
    }
    &:not(:last-child) {
      border-right: none;
    }
    & + & {
      border-left: 1px solid ${theme.colors.border.weak};
    }
    &:hover:not([aria-disabled='true']) {
      background-image: linear-gradient(${theme.colors.action.hover}, ${theme.colors.action.hover});
    }
    &[aria-disabled='true'] {
      cursor: not-allowed;
      color: ${theme.colors.action.disabledText};
    }
    &:focus-visible {
      position: relative;
      z-index: 1;
    }
  `,
  // the text button keeps the 32 px touch target of the zoom buttons
  edit: css`
    margin: 0;
    min-width: ${ROW_SIZE}px;
    min-height: ${ROW_SIZE}px;
    white-space: nowrap;
  `,
});

interface Props {
  /** The live view differs from the configured view: the reset button shows. */
  zoomed: boolean;
  /** Show Zoom in (+) and Zoom out (−) buttons in the zoom group from the initial view. */
  zoomControls?: boolean;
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
  /** The values of the **Highlight by** control; empty: no control. */
  highlightGroups?: readonly HighlightGroup[];
  /** The store of the highlight selection: the control writes it. */
  selection?: SelectionStore;
  /** The panel height in px: the list of the control is not higher. */
  height?: number;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  canZoomIn?: boolean;
  canZoomOut?: boolean;
  onReset: () => void;
  onEditBindings: () => void;
  /** The drawn height of the row in px, also when it wraps to more lines; 0 when there is no row or no layout. */
  onRowHeight: (height: number) => void;
  /** Dashboard edit: the whole grid rows of free space below the diagram that the fit can take; 0 shows nothing. */
  fitRows?: number;
  /** Writes the lower height to the dashboard grid. */
  onFitHeight?: () => void;
}

/**
 * The top-left row holds the zoom controls, the problem icon, the **Highlight by** control and, in panel edit, the
 * "Edit bindings" button.
 */
export const CornerControls = forwardRef<HTMLDivElement, Props>(function CornerControls(
  {
    zoomed,
    zoomControls = false,
    editing,
    width,
    problems,
    staleColor,
    light,
    highlightGroups,
    selection,
    height = 0,
    onZoomIn,
    onZoomOut,
    canZoomIn = true,
    canZoomOut = true,
    onReset,
    onEditBindings,
    onRowHeight,
    fitRows = 0,
    onFitHeight,
  },
  ref
) {
  const theme = useTheme2();
  const styles = useStyles2(getStyles);
  const hasProblems = problems.length > 0;
  const showStepButtons = !!(zoomControls && onZoomIn && onZoomOut);
  const showZoomGroup = showStepButtons || zoomed;
  const showHighlight = !!(selection && highlightGroups?.length);
  const showRow = !!(showZoomGroup || hasProblems || showHighlight || editing || fitRows > 0);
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
    >
      {showRow ? (
        <div ref={rowRef} className={styles.cornerRow} data-testid="dmap-corner-row">
          {showZoomGroup ? (
            <div className={styles.zoomGroup} role="group" aria-label="Zoom" data-testid="dmap-zoom-controls">
              {showStepButtons ? (
                <>
                  <IconButton
                    name="plus"
                    size="md"
                    tooltip="Zoom in"
                    tooltipPlacement="bottom"
                    className={styles.zoomButton}
                    data-testid="dmap-zoom-in"
                    aria-disabled={!canZoomIn || undefined}
                    onClick={canZoomIn ? onZoomIn : undefined}
                  />
                  <IconButton
                    name="minus"
                    size="md"
                    tooltip="Zoom out"
                    tooltipPlacement="bottom"
                    className={styles.zoomButton}
                    data-testid="dmap-zoom-out"
                    aria-disabled={!canZoomOut || undefined}
                    onClick={canZoomOut ? onZoomOut : undefined}
                  />
                </>
              ) : null}
              {zoomed ? (
                <IconButton
                  name="history-alt"
                  size="md"
                  tooltip="Reset zoom"
                  tooltipPlacement="bottom"
                  className={styles.zoomButton}
                  data-testid="dmap-reset-zoom"
                  onClick={onReset}
                />
              ) : null}
            </div>
          ) : null}
          {hasProblems ? <ProblemIcon problems={problems} staleColor={staleColor} light={light} /> : null}
          {showHighlight ? (
            <HighlightBy groups={highlightGroups!} store={selection!} width={width} height={height} />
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
    </div>
  );
});
