import React, { useState } from 'react';
import { css, cx } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { IconButton, useStyles2 } from '@grafana/ui';
import { type RowLight, useRowHighlight } from './rowHighlight';
import type { WarningItem } from '../stage/warningCells';

/** A warning text: the first line is the short line, the lines after it are the details. */
export function splitWarning(text: string): { summary: string; details: string[] } {
  const [summary, ...details] = text.split('\n');
  return { summary, details };
}

const getStyles = (theme: GrafanaTheme2) => ({
  head: css`
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: ${theme.spacing(1)};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  list: css`
    margin: 0;
    padding: 0;
    list-style: none;
  `,
  item: css`
    overflow-wrap: anywhere;
    & + li {
      margin-top: ${theme.spacing(0.75)};
      padding-top: ${theme.spacing(0.75)};
      border-top: 1px solid ${theme.colors.border.medium};
    }
  `,
  /* a warning about cells: the row lights them on the map */
  withCells: css`
    border-radius: ${theme.shape.radius.default};
    &:hover,
    &:focus-within {
      background: ${theme.colors.action.hover};
    }
    &:focus-visible {
      outline: 2px solid ${theme.colors.primary.main};
    }
  `,
  toggle: css`
    display: flex;
    gap: ${theme.spacing(0.5)};
    width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    &:focus-visible {
      outline: 2px solid ${theme.colors.primary.main};
    }
  `,
  marker: css`
    flex: none;
    width: 1em;
  `,
  details: css`
    margin: ${theme.spacing(0.5, 0, 0, 2)};
    white-space: pre-line;
    font-family: ${theme.typography.fontFamilyMonospace};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
});

/**
 * The pinned list of the warning badge: one short line for each warning. A line with details is a disclosure button:
 * it opens the details below it (for a failed query: each query with its expression, and the error text).
 *
 * A warning about cells lights them on the map while the pointer is on its row or its row has the focus (`light`, see
 * `useRowHighlight`). A row with no details is then a tab stop. A panel-level warning lights nothing. The key of a
 * warning, not its text, keeps its row across a refresh: the text has counts.
 */
export function WarningList({
  warnings,
  headingId,
  onClose,
  light,
}: {
  warnings: readonly WarningItem[];
  /** The id of the heading: the dialog that holds the list takes its name from it. */
  headingId?: string;
  onClose: () => void;
  /** The warning light of the rows: a row with cells lights them on the map. */
  light?: RowLight;
}) {
  const styles = useStyles2(getStyles);
  // the key of each warning; an index among the warnings with the same key, only for a unique React key
  const seen = new Map<string, number>();
  const rows = warnings.map(({ key: base, ids, text, cells }) => {
    const { summary, details } = splitWarning(text);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { key: n ? `${base}\n${n}` : base, ids, summary, details, cells };
  });
  const handlers = useRowHighlight(rows, light);
  // the open warnings by their key: a refresh that adds or removes a warning keeps each one open or closed
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(key)) {
        next.add(key);
      }
      return next;
    });
  return (
    <>
      <div className={styles.head}>
        <span id={headingId}>
          {warnings.length} warning{warnings.length === 1 ? '' : 's'}
        </span>
        <IconButton name="times" size="sm" aria-label="Close" onClick={onClose} data-testid="dmap-warning-close" />
      </div>
      <ul className={styles.list}>
        {rows.map(({ key, summary, details, cells }) => {
          const row = {
            className: cells.length ? cx(styles.item, styles.withCells) : styles.item,
            'data-testid': 'dmap-warning-item',
            'data-dmap-cells': cells.length || undefined,
            ...handlers(key),
          };
          if (!details.length) {
            return (
              <li key={key} {...row} tabIndex={cells.length ? 0 : undefined}>
                {summary}
              </li>
            );
          }
          const shown = open.has(key);
          return (
            <li key={key} {...row}>
              <button type="button" className={styles.toggle} aria-expanded={shown} onClick={() => toggle(key)}>
                <span className={styles.marker} aria-hidden="true">
                  {shown ? '▾' : '▸'}
                </span>
                <span>{summary}</span>
              </button>
              {shown ? (
                <div className={styles.details} data-testid="dmap-warning-details">
                  {details.join('\n')}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
