import { useEffect, useState } from 'react';

/** A row that can light cells on the map: a stable key (it stays the same across a refresh) and its cells now. */
export interface LitRow {
  key: string;
  cells: readonly string[];
}

/** The handlers that a row spreads on its element. */
export interface RowHandlers {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onFocus: () => void;
  onBlur: () => void;
}

// cell ids are draw.io ids: they have no NUL character
const SEP = '\u0000';

/**
 * The row of the last pointer enter or focus lights its cells with `onHighlight`. The cells come from
 * the current rows, so a refresh that changes the cells of the active row lights the new cells. A row that goes (a
 * refresh, a new diagram, the list or the band closes) clears the light: React sends no leave or blur for a removed
 * element. A row with no cells lights nothing. `onHighlight(null)` comes only after a light of this hook.
 */
export function useRowHighlight(
  rows: readonly LitRow[],
  onHighlight?: (cells: readonly string[] | null) => void
): (key: string) => RowHandlers {
  // the row of the last pointer enter or focus; its leave or its blur clears it, the leave of another row does not
  const [active, setActive] = useState<string | null>(null);
  // a row that went: forget it, so that a new row with the same key does not light with no pointer or focus on it
  if (active !== null && !rows.some((r) => r.key === active)) {
    setActive(null);
  }
  const cells = active === null ? undefined : rows.find((r) => r.key === active)?.cells;
  // one string for the cells: the effect runs only when the lit cells change, not on each render
  const lit = cells?.length ? cells.join(SEP) : '';
  useEffect(() => {
    if (!lit || !onHighlight) {
      return undefined;
    }
    onHighlight(lit.split(SEP));
    return () => onHighlight(null);
  }, [lit, onHighlight]);
  return (key) => ({
    onPointerEnter: () => setActive(key),
    onPointerLeave: () => setActive((k) => (k === key ? null : k)),
    onFocus: () => setActive(key),
    onBlur: () => setActive((k) => (k === key ? null : k)),
  });
}
