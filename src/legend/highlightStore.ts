import type { RowMarks } from './symbolRows';

export interface HighlightState {
  /** The cells of the active entry of the panel legend; null: no entry. */
  legend: string[] | null;
  /** The marks of the active legend row of the diagram; null: no row. */
  rows: RowMarks | null;
  /**
   * The last claim of a problem list row (a pointer enter or a focus): the token of the claim and the cells of the
   * row now (empty: a row that lights nothing); null: no row.
   */
  problem: { token: number; cells: readonly string[] } | null;
}

export interface HighlightStore {
  /** The same object until a change. */
  get(): HighlightState;
  setLegend(ids: string[] | null): void;
  setRows(marks: RowMarks | null): void;
  /**
   * A pointer enter or a focus on a problem list row: the row takes the problem light from any row before it, also
   * from the same row. Returns the token of this claim.
   */
  claimProblem(cells: readonly string[]): number;
  /** The cells of the row of claim `token` changed (a refresh): only the last claim writes the light. */
  updateProblem(token: number, cells: readonly string[]): void;
  /** The row of claim `token` lost the pointer or the focus, or went: only the last claim clears the light. */
  releaseProblem(token: number): void;
  /** Sets all to null. */
  clear(): void;
  /** Calls `listener` after each change. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/** The part of the store that the problem list uses: its rows claim, update and release the problem light. */
export type ProblemHighlight = Pick<
  HighlightStore,
  'get' | 'claimProblem' | 'updateProblem' | 'releaseProblem' | 'subscribe'
>;

/** True while a problem list row has the light and lights cells. */
export const problemLit = (state: HighlightState) => (state.problem?.cells.length ?? 0) > 0;

const sameCells = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * The legend and problem highlight of one panel, outside React state: a hover writes it, and only the highlight effect
 * reads it, so a hover does not render the panel. A write of the same value (identity) does not call the listeners.
 */
export function createHighlightStore(): HighlightStore {
  let state: HighlightState = { legend: null, rows: null, problem: null };
  const listeners = new Set<() => void>();
  let token = 0;
  const set = (next: HighlightState) => {
    if (next.legend === state.legend && next.rows === state.rows && next.problem === state.problem) {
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
    claimProblem: (cells) => {
      token += 1;
      set({ ...state, problem: { token, cells } });
      return token;
    },
    updateProblem: (claim, cells) => {
      const problem = state.problem;
      if (problem?.token === claim && !sameCells(problem.cells, cells)) {
        set({ ...state, problem: { ...problem, cells } });
      }
    },
    releaseProblem: (claim) => {
      if (state.problem?.token === claim) {
        set({ ...state, problem: null });
      }
    },
    clear: () => set({ legend: null, rows: null, problem: null }),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
