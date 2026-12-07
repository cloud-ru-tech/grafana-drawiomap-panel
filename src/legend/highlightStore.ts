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

/** The cells of the stage that a highlight marks (`highlightCells`). */
export interface LitCells {
  /** The cells that the highlight is about: the ones that are not hits dim. */
  members: string[];
  /** The cells that stay bright; null: no highlight, all marks go. */
  hits: string[] | null;
}

/** What the panel gives to the highlight besides the store. */
interface LitScope {
  /** Every cell of the stage: a problem list row dims all the others. Read only while a problem row has the light. */
  all: Iterable<string>;
  /** The cells of the blocks of the panel legend. */
  legendMembers: string[];
  /** The panel legend has blocks: without them its entry lights nothing. */
  legendShown: boolean;
}

/**
 * The cells that the stage marks for a highlight state. One source at a time, by priority:
 *
 * 1. a problem list row that lights cells (the pointer is on the list, not on the map): every other cell dims;
 * 2. a legend row of the diagram (a portograph row with a symbol): the other cells with a symbol dim;
 * 3. the active entry of the panel legend: the other cells of the legend dim.
 *
 * A problem row with no cells lights nothing and does not hide the sources below it.
 */
export function litCells(state: HighlightState, scope: LitScope): LitCells {
  const { legend, rows, problem } = state;
  if (problem?.cells.length) {
    return { members: [...scope.all], hits: [...problem.cells] };
  }
  if (rows) {
    return { members: rows.members, hits: rows.hits };
  }
  return { members: scope.legendMembers, hits: scope.legendShown ? legend : null };
}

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
