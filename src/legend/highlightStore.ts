import type { RowMarks } from './symbolRows';

export interface HighlightState {
  /** The cells of the active entry of the panel legend; null: no entry. */
  legend: string[] | null;
  /** The marks of the active legend row of the diagram; null: no row. */
  rows: RowMarks | null;
  /**
   * The last claim of a warning row or a status band row (a pointer enter or a focus): the list of the row, the token
   * of the claim and the cells of the row now (empty: a row that lights nothing); null: no row.
   */
  warning: { owner: WarningOwner; token: number; cells: readonly string[] } | null;
}

/** The list that lights a warning: the pinned warning list or the status band. */
export type WarningOwner = 'list' | 'band';

export interface HighlightStore {
  /** The same object until a change. */
  get(): HighlightState;
  setLegend(ids: string[] | null): void;
  setRows(marks: RowMarks | null): void;
  /**
   * A pointer enter or a focus on a row of `owner`: the row takes the warning light from any row before it, also
   * from the same row. Returns the token of this claim.
   */
  claimWarning(owner: WarningOwner, cells: readonly string[]): number;
  /** The cells of the row of claim `token` changed (a refresh): only the last claim writes the light. */
  updateWarning(token: number, cells: readonly string[]): void;
  /** The row of claim `token` lost the pointer or the focus, or went: only the last claim clears the light. */
  releaseWarning(token: number): void;
  /** Sets all to null. */
  clear(): void;
  /** Calls `listener` after each change. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

const sameCells = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * The legend and warning highlight of one panel, outside React state: a hover writes it, and only the highlight effect reads it,
 * so a hover does not render the panel. A write of the same value (identity) does not call the listeners.
 */
export function createHighlightStore(): HighlightStore {
  let state: HighlightState = { legend: null, rows: null, warning: null };
  const listeners = new Set<() => void>();
  let token = 0;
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
    claimWarning: (owner, cells) => {
      token += 1;
      set({ ...state, warning: { owner, token, cells } });
      return token;
    },
    updateWarning: (claim, cells) => {
      const warning = state.warning;
      if (warning?.token === claim && !sameCells(warning.cells, cells)) {
        set({ ...state, warning: { ...warning, cells } });
      }
    },
    releaseWarning: (claim) => {
      if (state.warning?.token === claim) {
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
