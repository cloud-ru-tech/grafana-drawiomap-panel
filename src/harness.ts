import type { DataFrame } from '@grafana/data';
import { candidatesFor as findCandidates, type Candidate, type CandidateContext } from './binding/candidates';
import { indexSeries } from './query/seriesIndex';
import type { Series } from './query/snapshot';
import { bind as bindPanel, type BindInput, type BindResult, type BoundCell, type BoundUse } from './binding/bind';
import type { AttrOrigin, MeasuredEnd } from './binding/identity';
import { createRegexCache, parseMatchBlock, resolveBlock, type ResolvedMatcher } from './config/matcher';
import type { UsePath } from './config/report';
import type { Status, StatusState } from './binding/status';
import type { Use } from './binding/uses';
import { buildCard as buildPanelCard, type CardContext, type CardModel } from './interact/cardModel';
import { chartRow } from './rows/rowModel';
import type { HistoryRow } from './rows/types';
import type { CellPatch, RowSlot, TextState } from './types';

export { attrOf } from './binding/cellAttrs';
export type { Candidate, CandidateContext } from './binding/candidates';
export { edgeEnds, endAttr } from './binding/edgeEnds';
export {
  createIdentity,
  endCap,
  identityNames,
  inheritableNames,
  isEndFree,
  isOwnOnly,
  linkAttr,
  measuredEnd,
  ownerAttr,
} from './binding/identity';
export { validateConfig } from './config/validate';
export { buildCellIndex, cellMetas, mountSvg } from './render/svgStage';
export { sanitizeSvg } from './render/sanitize';
export { buildLegend } from './legend/model';
export { fnv1a } from './util/hash';
export { setCellAttrs } from './editor/setCellAttrs';

const candidateSeries = new WeakMap<DataFrame[], Map<string, Series[]>>();

/**
 * `candidatesFor` as consumer scripts call it: with the frames of each refId. The panel gives the search the series
 * of `panelQueries`. Here each frames array is indexed once.
 */
export function candidatesFor(
  cellId: string,
  result: HarnessBound,
  framesByRefId: ReadonlyMap<string, DataFrame[]>,
  ctx: CandidateContext
): Candidate[] {
  const seriesFor = (refId: string): Series[] => {
    const frames = framesByRefId.get(refId);
    if (!frames) {
      return [];
    }
    let byRefId = candidateSeries.get(frames);
    if (!byRefId) {
      byRefId = new Map();
      candidateSeries.set(frames, byRefId);
    }
    let series = byRefId.get(refId);
    if (!series) {
      series = indexSeries(frames, refId).series;
      byRefId.set(refId, series);
    }
    return series;
  };
  return findCandidates(cellId, { cells: result.boundCells }, seriesFor, ctx);
}

/** A status as consumer scripts read it: `severity` is the earlier name of `state`. */
type HarnessStatus = Status & { readonly severity: StatusState };

/**
 * A patch as consumer scripts read it: the fields of `CellPatch`, and the earlier names of four of them. `statusV4`
 * and `statusView` are `status`, `shape` is `text`, `rowsV4` is `rows`.
 */
type HarnessPatch = Omit<CellPatch, 'status' | 'staleAfter'> & {
  status?: HarnessStatus;
  staleAfter?: { at: number; status: HarnessStatus };
  readonly statusV4?: HarnessStatus;
  readonly statusView?: HarnessStatus;
  readonly shape?: TextState;
  readonly rowsV4?: RowSlot[];
};

// The earlier names are getters that are not enumerable: a copy, a comparison or a JSON text of a patch has only the
// fields of `CellPatch`. Each getter reads the present field, so the two names never give different data.
const EARLIER_STATUS_NAMES: PropertyDescriptorMap = {
  severity: {
    get(this: Status) {
      return this.state;
    },
  },
};
const EARLIER_PATCH_NAMES: PropertyDescriptorMap = {
  statusV4: {
    get(this: CellPatch) {
      return this.status;
    },
  },
  statusView: {
    get(this: CellPatch) {
      return this.status;
    },
  },
  shape: {
    get(this: CellPatch) {
      return this.text;
    },
  },
  rowsV4: {
    get(this: CellPatch) {
      return this.rows;
    },
  },
};

function withEarlierNames(patch: CellPatch): HarnessPatch {
  for (const status of [patch.status, patch.staleAfter?.status]) {
    if (status) {
      Object.defineProperties(status, EARLIER_STATUS_NAMES);
    }
  }
  return Object.defineProperties(patch, EARLIER_PATCH_NAMES) as HarnessPatch;
}

/** A bound cell as consumer scripts read it: its patch also answers to the earlier field names. */
type HarnessCell = Omit<BoundCell, 'patch'> & { patch?: HarnessPatch };

/**
 * The result of the bind as consumer scripts read it. `cells` keeps its earlier meaning: class name → the ids of the
 * cells of the class (`byClass` in the panel). `boundCells` holds the bound cells of the panel (cell id → the bound
 * cell). The other maps are those that earlier versions of the harness gave, one for each part of a bound cell. Each
 * of them is a view of `boundCells`: the two never give different data.
 */
export interface HarnessBindResult extends Omit<BindResult, 'cells'> {
  /** class name → the ids of the cells whose `bind` names it: the same map as `byClass` */
  cells: Map<string, string[]>;
  /** cell id → what the bind found for the cell (`BindResult.cells` of the panel) */
  boundCells: Map<string, HarnessCell>;
  /** cell id → the patch of the cell */
  patches: Map<string, HarnessPatch>;
  /** cell id → the uses of a cell that binds */
  uses: Map<string, Use[]>;
  /** cell id → use path → the series that the use selects for the cell */
  series: Map<string, Map<UsePath, Series[]>>;
  /** cell id → the YAML path of the `match` of the cell after its override */
  matchOrigins: Map<string, string>;
  /** cell id → each name that the bind read from another cell, with the cell that gave it */
  inherited: Map<string, Map<string, AttrOrigin>>;
  /** bound edge id → the capacity of each geometric direction */
  capacity: Map<string, NonNullable<BoundCell['capacity']>>;
  /** bound edge id → its measured end */
  measured: Map<string, MeasuredEnd>;
  /** cell id → use path → the resolved matchers of the use, or why the match fails */
  resolved: Map<string, Map<UsePath, { matchers: ResolvedMatcher[] } | { problem: string; detail?: string }>>;
}

/**
 * The part of the harness bind result that the helpers of the harness read (`buildCard`, `historyOf`,
 * `candidatesFor`): the bound cells.
 */
export type HarnessBound = Pick<HarnessBindResult, 'boundCells'>;

/** The resolved matchers of a use, or why its match fails, in the shape of the earlier `resolved` map. */
function resolvedOf(use: BoundUse): { matchers: ResolvedMatcher[] } | { problem: string; detail?: string } {
  const failed = use.matchProblem ?? (use.resolved ? undefined : use.problem);
  return failed
    ? { problem: failed.reason, ...(failed.detail ? { detail: failed.detail } : {}) }
    : { matchers: use.resolved ?? [] };
}

/**
 * The bind of the panel (`binding/bind.ts`) for consumer scripts. Each patch is the patch of the panel, and it also
 * answers to the field names that earlier versions of the harness gave. The result has the bound cells of the panel
 * (`boundCells`) and the earlier maps (`cells`, `patches`, `uses`, `series`, `matchOrigins`, `inherited`, `capacity`,
 * `measured`, `resolved`). The panel code has only the present names and shapes: the earlier ones are added here and
 * nowhere else.
 */
export function bind(input: BindInput): HarnessBindResult {
  const bound = bindPanel(input);
  const out: HarnessBindResult = {
    ...bound,
    cells: bound.byClass,
    boundCells: bound.cells as Map<string, HarnessCell>,
    patches: new Map(),
    uses: new Map(),
    series: new Map(),
    matchOrigins: new Map(),
    inherited: new Map(),
    capacity: new Map(),
    measured: new Map(),
    resolved: new Map(),
  };
  for (const [id, cell] of bound.cells) {
    if (cell.patch) {
      out.patches.set(id, withEarlierNames(cell.patch));
    }
    // only a cell that binds has a class: a cell that cannot bind has only its patch
    if (cell.cls) {
      out.uses.set(
        id,
        cell.uses.map((u) => u.use)
      );
      out.series.set(id, new Map(cell.uses.map((u) => [u.use.path, u.series])));
      out.resolved.set(id, new Map(cell.uses.map((u) => [u.use.path, resolvedOf(u)])));
    }
    if (cell.matchOrigin !== undefined) {
      out.matchOrigins.set(id, cell.matchOrigin);
    }
    if (cell.inherited) {
      out.inherited.set(id, cell.inherited);
    }
    if (cell.capacity) {
      out.capacity.set(id, cell.capacity);
    }
    if (cell.measured) {
      out.measured.set(id, cell.measured);
    }
  }
  return out;
}

/** Parse a v4 match block, then resolve its cell attributes with the shared matcher. */
export function compileMatcher(
  block: Parameters<typeof parseMatchBlock>[0],
  attrs: Parameters<typeof resolveBlock>[1],
  path = 'match',
  cache = createRegexCache()
) {
  const parsed = parseMatchBlock(block, path);
  return parsed.ok ? resolveBlock(parsed.block, attrs, cache) : parsed;
}

/**
 * The context of a card as consumer scripts give it. Earlier versions read the config (`validated`), the panel data
 * (`data`) and the settled refIds a second time; the card now reads all of it from the bound cells, so these fields
 * are accepted and not read.
 */
export type HarnessCardContext = CardContext & { validated?: unknown; data?: unknown; settled?: unknown };

/** The card of a cell (`interact/cardModel.ts`), from the result of the harness `bind`. */
export function buildCard(cellId: string, bound: HarnessBound, ctx: HarnessCardContext): CardModel {
  return buildPanelCard(cellId, { cells: bound.boundCells }, ctx);
}

/** Read one bound use as a history row with the same rules as the v4 card. */
export function historyOf(
  cellId: string,
  use: Use,
  bound: HarnessBound,
  ctx: HarnessCardContext
): HistoryRow | undefined {
  const chart = { kind: 'history' as const, query: use.refId };
  const row = chartRow({ cellId, path: use.path, chart }, { cells: bound.boundCells }, ctx);
  return row?.kind === 'history' ? row : undefined;
}
