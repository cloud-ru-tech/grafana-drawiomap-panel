import React, { forwardRef, useLayoutEffect, useRef } from 'react';
import { css } from '@emotion/css';
import { Button, IconButton, useTheme2 } from '@grafana/ui';
import type { ProblemItem } from '../problems/types';
import { followTop } from '../util/followViewport';
import type { ProblemHighlight } from '../legend/highlightStore';
import { ProblemIcon, ROW_SIZE } from './ProblemIcon';

export { LIST_FADED } from './ProblemIcon';

/** Below this panel width in px the "Edit bindings" button shows only its icon: the text does not fit. */
export const EDIT_TEXT_MIN_WIDTH = 160;

/** The height of the top-left row: 32 px when any item shows, 0 when the row is empty. */
export const cornerRowHeight = (buttons: boolean, problems: number) => (buttons || problems > 0 ? ROW_SIZE : 0);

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
  const hasProblems = problems.length > 0;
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
          {hasProblems ? <ProblemIcon problems={problems} staleColor={staleColor} light={light} /> : null}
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
