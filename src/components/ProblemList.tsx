import React, { useState } from 'react';
import { css, cx } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { IconButton, useStyles2, useTheme2 } from '@grafana/ui';
import { formatProblemParts, problemColor, type ProblemDetailPart, type ProblemItem } from '../problems/problems';
import { useRowHighlight } from './rowHighlight';
import type { ProblemHighlight } from '../legend/highlightStore';

const getStyles = (theme: GrafanaTheme2) => ({
  head: css`
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: ${theme.spacing(1)};
    margin-bottom: ${theme.spacing(0.5)};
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
  /* a problem about cells: the row lights them on the map */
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
    align-items: flex-start;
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
  dot: css`
    flex: none;
    width: 8px;
    height: 8px;
    margin-top: 5px;
    border-radius: 50%;
  `,
  marker: css`
    flex: none;
    width: 1em;
    color: ${theme.colors.text.secondary};
  `,
  details: css`
    margin: ${theme.spacing(0.5, 0, 0, 2.5)};
    white-space: pre-line;
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    code {
      font-family: ${theme.typography.fontFamilyMonospace};
      font-size: 0.92em;
      padding: 0 3px;
      border-radius: ${theme.shape.radius.default};
      background: ${theme.colors.background.secondary};
    }
  `,
});

/**
 * Text for a screen reader only: the severity word of a problem. The dot beside it shows the severity as a colour,
 * which is not enough alone.
 */
const srOnly = css`
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
`;

/** Renders inline backtick spans in plugin-written prose as React `<code>` elements without HTML injection. */
function renderInlineCode(text: string): React.ReactNode {
  if (!text.includes('`')) {
    return text;
  }
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, i) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code> : part
  );
}

/** Renders structured problem detail parts: only plugin prose parses backticks; literal segments stay verbatim. */
function renderDetails(parts: readonly ProblemDetailPart[]): React.ReactNode {
  return parts.map((part, i) => {
    if (part.kind === 'code') {
      return <code key={i}>{part.text}</code>;
    }
    if (part.kind === 'prose') {
      return <React.Fragment key={i}>{renderInlineCode(part.text)}</React.Fragment>;
    }
    return <React.Fragment key={i}>{part.text}</React.Fragment>;
  });
}

/**
 * The pinned list of the problem icon: one short line for each problem with a disclosure for its details (cause and
 * fix).
 *
 * A problem about cells lights them on the map while the pointer is on its row or its row has the focus (`light`, see
 * `useRowHighlight`). A row with no details is then a tab stop. A panel-level problem with no cells lights nothing.
 * The key of a problem, not its text, keeps its row across a refresh: the text has counts.
 */
export function ProblemList({
  problems,
  headingId,
  onClose,
  staleColor,
  light,
}: {
  problems: readonly ProblemItem[];
  /** The id of the heading: the dialog that holds the list takes its name from it. */
  headingId?: string;
  onClose: () => void;
  /** The resolved Stale colour of the panel, for stale-severity markers. */
  staleColor?: string;
  /** The highlight light of the rows: a row with cells lights them on the map. */
  light?: ProblemHighlight;
}) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  // the key of each problem; an index among problems with the same key, only for a unique React key
  const seen = new Map<string, number>();
  const rows = problems.map((problem) => {
    const n = seen.get(problem.key) ?? 0;
    seen.set(problem.key, n + 1);
    const key = n ? `${problem.key}\n${n}` : problem.key;
    return { key, problem, ids: problem.ids, cells: problem.cells };
  });
  const handlers = useRowHighlight(rows, light);
  // the open disclosures by their key: a refresh that adds or removes a problem keeps each one open or closed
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
          {problems.length} {problems.length === 1 ? 'problem' : 'problems'}
        </span>
        <IconButton name="times" size="sm" aria-label="Close" onClick={onClose} data-testid="dmap-problem-close" />
      </div>
      <ul className={styles.list}>
        {rows.map(({ key, problem, cells }) => {
          const dotColor = problemColor(problem.severity, theme, staleColor);
          const detailParts = formatProblemParts(problem);
          const row = {
            className: cells.length ? cx(styles.item, styles.withCells) : styles.item,
            'data-testid': 'dmap-problem-item',
            'data-dmap-severity': problem.severity,
            'data-dmap-cells': cells.length || undefined,
            ...handlers(key),
          };
          const shown = open.has(key);
          return (
            <li key={key} {...row}>
              <button type="button" className={styles.toggle} aria-expanded={shown} onClick={() => toggle(key)}>
                <span className={styles.marker} aria-hidden="true">
                  {shown ? '▾' : '▸'}
                </span>
                <span className={styles.dot} style={{ background: dotColor }} aria-hidden="true" />
                <span>
                  <span className={srOnly} data-testid="dmap-problem-severity">
                    {problem.severity}:{' '}
                  </span>
                  {problem.summary}
                </span>
              </button>
              {shown ? (
                <div className={styles.details} data-testid="dmap-problem-details">
                  {renderDetails(detailParts)}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
