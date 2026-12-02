import type { RowMarks } from './symbolRows';

export interface HighlightState {
  /** The cells of the active entry of the panel legend; null: no entry. */
  legend: string[] | null;
  /** The marks of the active legend row of the diagram; null: no row. */
  rows: RowMarks | null;
  /**
   * The cells of the warning row or the status band row under the pointer or with the focus, and the list that lit
   * them; null: no row.
   */
  warning: { owner: WarningOwner; cells: readonly string[] } | null;
}

/** The list that lights a warning: the pinned warning list or the status band. */
export type WarningOwner = 'list' | 'band';

export interface HighlightStore {
  /** The same object until a change. */
  get(): HighlightState;
  setLegend(ids: string[] | null): void;
  setRows(marks: RowMarks | null): void;
  /** Lights `cells` for `owner`. null clears the light only when `owner` lit it: one list does not clear the other. */
  setWarning(owner: WarningOwner, cells: readonly string[] | null): void;
  /** Sets all to null. */
  clear(): void;
  /** Calls `listener` after each change. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/**
 * The legend and warning highlight of one panel, outside React state: a hover writes it, and only the highlight effect reads it,
 * so a hover does not render the panel. A write of the same value (identity) does not call the listeners.
 */
export function createHighlightStore(): HighlightStore {
  let state: HighlightState = { legend: null, rows: null, warning: null };
  const listeners = new Set<() => void>();
  const set = (next: HighlightState) => {
    if (next.legend === state.legend && next.rows === state.rows && next.warning === state.warning) {
      return;
    }
    state = next;
    for (const listener of [...listeners]) {
      listener();
    }
  };
  return {
    get: () => state,
    setLegend: (legend) => set({ ...state, legend }),
    setRows: (rows) => set({ ...state, rows }),
    setWarning: (owner, cells) => {
      if (cells) {
        set({ ...state, warning: { owner, cells } });
      } else if (state.warning?.owner === owner) {
        set({ ...state, warning: null });
      }
    },
    clear: () => set({ legend: null, rows: null, warning: null }),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
