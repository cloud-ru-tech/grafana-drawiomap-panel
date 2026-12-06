import type { DataFrame } from '@grafana/data';
import { candidatesFor as findCandidates, type Candidate, type CandidateContext } from './binding/candidates';
import { indexSeries } from './query/seriesIndex';
import type { Series } from './query/snapshot';
import { bind as bindPanel, type BindInput, type BindResult } from './binding/bind';
import { createRegexCache, parseMatchBlock, resolveBlock } from './binding/matcher';
import type { Status, StatusState } from './binding/status';
import type { Use } from './binding/uses';
import { chartRow } from './interact/cardModel';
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
export { validateConfig } from './model/validate';
export { buildCellIndex, cellMetas, mountSvg } from './render/svgStage';
export { sanitizeSvg } from './render/sanitize';
export { buildCard } from './interact/cardModel';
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
  result: BindResult,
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
  return findCandidates(cellId, result, seriesFor, ctx);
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

/**
 * The bind of the panel (`binding/bind.ts`) for consumer scripts. Each patch is the patch of the panel, and it also answers
 * to the field names that earlier versions of the harness gave. The panel code has only the present names: the
 * earlier ones are added here and nowhere else.
 */
export function bind(input: BindInput): Omit<BindResult, 'patches'> & { patches: Map<string, HarnessPatch> } {
  const bound = bindPanel(input);
  const patches = new Map<string, HarnessPatch>();
  for (const [id, patch] of bound.patches) {
    patches.set(id, withEarlierNames(patch));
  }
  return { ...bound, patches };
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

/** Read one bound use as a history row with the same rules as the v4 card. */
export function historyOf(
  cellId: string,
  use: Use,
  bound: Parameters<typeof chartRow>[1],
  ctx: Parameters<typeof chartRow>[2]
) {
  return chartRow({ cellId, path: use.path, chart: { kind: 'history', query: use.refId } }, bound, ctx);
}
