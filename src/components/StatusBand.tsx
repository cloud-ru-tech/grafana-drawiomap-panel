import React, { useEffect } from 'react';
import { css, cx } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { useStyles2, useTheme2 } from '@grafana/ui';
import { STATUS_SEVERITY, type StatusView } from '../binding/status';
import { LOADING_DATA, NO_DATA_TEXT, QUERY_FAILED } from '../binding/statusV4';
import { STALE_MARKER, statusColor } from '../binding/color';
import type { PatchMap } from '../types';

/** Height of one band row in px. The panel computes the band height from it before it renders. */
export const BAND_ROW = 20;
const BAND_PAD = 4;

export interface BandLayout {
  /** causes that the band shows */
  causes: number;
  /** causes behind the "+k more" row */
  hidden: number;
  /** the last row is "+k more" or "Show less" */
  toggle: boolean;
  /** band height in px, 0 when the band is not shown */
  height: number;
}

/**
 * The band above the diagram. Collapsed, it has at most maxRows rows and at most half of the panel height: when
 * there are more causes, the last row is "+k more" (with one row: "k causes"). Expanded, it shows all causes and
 * a "Show less" row, up to half of the panel height (then it scrolls). maxRows 0 hides the band. The band takes
 * its own space, so it never covers the diagram.
 */
export function bandLayout(count: number, maxRows: number, expanded: boolean, panelHeight: number): BandLayout {
  const max = Math.min(Math.floor(maxRows), Math.max(1, Math.floor((panelHeight / 2 - BAND_PAD) / BAND_ROW)));
  if (count === 0 || !(max > 0)) {
    return { causes: 0, hidden: 0, toggle: false, height: 0 };
  }
  if (count <= max) {
    return { causes: count, hidden: 0, toggle: false, height: count * BAND_ROW + BAND_PAD };
  }
  if (expanded) {
    const content = (count + 1) * BAND_ROW + BAND_PAD;
    const height = Math.min(content, Math.max(BAND_ROW + BAND_PAD, Math.floor(panelHeight / 2)));
    return { causes: count, hidden: 0, toggle: true, height };
  }
  const causes = max - 1;
  return { causes, hidden: count - causes, toggle: true, height: max * BAND_ROW + BAND_PAD };
}

const cells = (n: number) => `${n} cell${n === 1 ? '' : 's'}`;
const marker = (state: StatusView['state']) => (state === 'stale' ? STALE_MARKER : state === 'missing' ? '?' : '!');

/** One row of the v4 band (spec 3.4). `text` is the full row text. */
export interface BandRowV4 {
  text: string;
  refId: string;
  count: number;
  severity: StatusView['state'];
  /** the cells of the row: a hover or the focus on the row lights them on the map */
  cellIds: string[];
}

/** The text of a band row for stale cells. A stale value is never shown as fresh (A10). */
const STALE_TEXT = 'Stale';

/**
 * The rows of the v4 band (spec 3.4): one row for each severity, text and refId of the cells that are not normal.
 * The row text is `<text> · <refId>: <n> cells`. A status with no value text ("–") gives its reason as the text.
 * A stale status gives "Stale", not its last value text, so all stale cells of a refId share one row (A10).
 * The order is worst first, then the most cells first. `failedLabel` names the datasource of a failed query in place
 * of "Query failed". No rows when "Loading data" is the only reason (the first load).
 */
export function bandRowsV4(patches: PatchMap, failedLabel?: (refId: string) => string | undefined): BandRowV4[] {
  const groups = new Map<
    string,
    { label: string; refId: string; severity: StatusView['state']; cellIds: Set<string> }
  >();
  let onlyLoading = true;
  for (const { cellId, statusView: status } of patches.values()) {
    if (!status || status.severity === 'normal') {
      continue;
    }
    const { severity } = status;
    onlyLoading &&= status.reason === LOADING_DATA && severity !== 'stale';
    const reason = (status.reason === QUERY_FAILED && failedLabel?.(status.refId)) || status.reason;
    const label =
      severity === 'stale' ? STALE_TEXT : status.text && status.text !== NO_DATA_TEXT ? status.text : reason;
    const { refId } = status;
    const key = JSON.stringify([severity, label, refId]);
    const group = groups.get(key) ?? { label, refId, severity, cellIds: new Set<string>() };
    groups.set(key, group);
    group.cellIds.add(cellId);
  }
  // The first load: the grey cells, the loading bar of Grafana and the hover card show it. A band would push the
  // diagram down and move it up again when the data comes.
  if (onlyLoading) {
    return [];
  }
  return [...groups.values()]
    .sort((a, b) => STATUS_SEVERITY[a.severity] - STATUS_SEVERITY[b.severity] || b.cellIds.size - a.cellIds.size)
    .map(({ label, refId, severity, cellIds }) => ({
      text: `${label} · ${refId}: ${cells(cellIds.size)}`,
      refId,
      count: cellIds.size,
      severity,
      cellIds: [...cellIds],
    }));
}

const getStyles = (theme: GrafanaTheme2) => ({
  band: css`
    box-sizing: border-box;
    flex: none;
    overflow-y: auto;
    padding: ${BAND_PAD / 2}px ${theme.spacing(1)};
    border-bottom: 1px solid ${theme.colors.border.weak};
    background: ${theme.colors.background.primary};
    font-size: 12px;
    line-height: ${BAND_ROW}px;
  `,
  list: css`
    margin: 0;
    padding: 0;
    list-style: none;
  `,
  row: css`
    display: flex;
    gap: ${theme.spacing(1)};
    height: ${BAND_ROW}px;
    white-space: nowrap;
  `,
  /* a row that lights its cells on the map */
  lit: css`
    border-radius: ${theme.shape.radius.default};
    &:hover,
    &:focus-visible {
      background: ${theme.colors.action.hover};
    }
    &:focus-visible {
      outline: 2px solid ${theme.colors.primary.main};
      outline-offset: -2px;
    }
  `,
  state: css`
    flex: none;
    font-weight: ${theme.typography.fontWeightBold};
  `,
  reason: css`
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: ${theme.colors.text.primary};
  `,
  more: css`
    height: ${BAND_ROW}px;
    padding: 0;
    border: none;
    background: none;
    color: ${theme.colors.text.link};
    font: inherit;
    cursor: pointer;
    &:hover,
    &:focus-visible {
      text-decoration: underline;
    }
  `,
});

interface Props {
  /** the rows of `bandRowsV4` */
  rowsV4: BandRowV4[];
  layout: BandLayout;
  expanded: boolean;
  onToggle: () => void;
  /** The resolved **Stale colour** of the panel; the palette orange when absent. */
  staleColor?: string;
  /** A row under the pointer or with the focus: its cells, or null. */
  onHighlight?: (cells: readonly string[] | null) => void;
}

/** One row per band row of `bandRowsV4`: the marker in the theme colour of its severity and the row text. */
export const StatusBand = React.forwardRef<HTMLElement, Props>(function StatusBand(
  { rowsV4, layout, expanded, onToggle, staleColor, onHighlight },
  ref
) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  // the band goes (no cause left, or a new diagram): React sends no leave or blur for the rows that it removes
  const shown = layout.height > 0;
  useEffect(() => {
    if (shown) {
      return () => onHighlight?.(null);
    }
    return undefined;
  }, [shown, onHighlight]);
  const clear = () => onHighlight?.(null);
  if (!layout.height) {
    return null;
  }
  const hiddenCells = rowsV4.slice(layout.causes).reduce((n, r) => n + r.count, 0);
  return (
    <section
      ref={ref}
      className={styles.band}
      style={{ height: layout.height }}
      aria-label="Status summary"
      data-testid="dmap-status-band"
    >
      <ul className={styles.list} onPointerLeave={clear}>
        {rowsV4.slice(0, layout.causes).map((r) => (
          <li
            key={`${r.severity}\n${r.text}`}
            className={cx(styles.row, onHighlight && styles.lit, 'dmap-status-summary')}
            title={r.text}
            data-dmap-state={r.severity}
            data-dmap-count={r.count}
            // a tab stop: the focus lights the cells of the row, as a hover does
            tabIndex={onHighlight ? 0 : undefined}
            onPointerEnter={() => onHighlight?.(r.cellIds.length ? r.cellIds : null)}
            onFocus={() => onHighlight?.(r.cellIds.length ? r.cellIds : null)}
            onBlur={clear}
          >
            <span className={styles.state} style={{ color: statusColor({ state: r.severity }, theme, staleColor) }}>
              {marker(r.severity)}
            </span>
            <span className={styles.reason}>{r.text}</span>
          </li>
        ))}
        {layout.toggle ? (
          <li className={styles.row}>
            <button type="button" className={styles.more} aria-expanded={expanded} onClick={onToggle}>
              {expanded
                ? 'Show less'
                : layout.causes
                  ? `+${layout.hidden} more (${cells(hiddenCells)})`
                  : `${layout.hidden} causes (${cells(hiddenCells)})`}
            </button>
          </li>
        ) : null}
      </ul>
    </section>
  );
});
