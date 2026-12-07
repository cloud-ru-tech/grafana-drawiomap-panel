import { formattedValueToString, type Field, type PanelData } from '@grafana/data';
import type { BindingConfig, MatchBlock } from '../config/v4';
import type { validateConfig } from '../config/validate';
import { reduceAcross } from '../query/reduce';
import { equalityKey } from '../query/seriesIndex';
import { panelQueries, type PanelQueries, type PanelQuery } from '../query/panelQueries';
import type { QuerySnapshot, Series } from '../query/snapshot';
import type {
  BindContext,
  CellIndex,
  CellMeta,
  CellPatch,
  HalfState,
  LinkTarget,
  PatchMap,
  RowSlot,
  SeriesInfo,
  TextState,
} from '../types';
import { capacity, type LinkCapacity } from './capacity';
import { effectiveClass, type ResolvedClass } from '../config/classes';
import { noDataColor } from './color';
import { endContextOf, type EndContext } from './edgeEnds';
import {
  createIdentity,
  endCap,
  identityNames,
  isEndFree,
  usePlan as planUses,
  type AttrOrigin,
  type MeasuredEnd,
} from './identity';
import { autoSpeed, scaleSpeedWidths } from './linkWidth';
import { halfState } from './engine';
import { freshnessMs, staleCheck } from './freshness';
import { linkFeeds } from './linkFeeds';
import {
  createRegexCache,
  parseMatchBlock,
  resolveBlock,
  type ParseResult,
  type ResolvedMatcher,
} from '../config/matcher';
import { Report, type CellsFree, type ReportEntry, type UsePath } from '../config/report';
import type { StaleAge, Status, StatusProblemKind } from './status';
import { NO_DATA_TEXT, statusOfUse } from './statusEval';
import { directionHistory, shownField } from './rowData';
import { resolveLink, resolveTemplate, type TemplateScope } from '../config/template';
import { defaultReduce } from '../query/units';
import { fieldPath, LINK_FIELDS, listUses, type Use } from './uses';

export interface BindInput {
  index: CellIndex;
  /** The diagram XML: its drawn ends take precedence over the export-time portograph ends. */
  xml?: string;
  validated: ReturnType<typeof validateConfig>;
  data: PanelData;
  ctx: BindContext;
  /** RefIds that already completed at least one load; keeps their previous empty result during a refresh. */
  settled?: ReadonlySet<string>;
}

/**
 * One binding use of one cell with what the bind found for it: the snapshot of its query, the series that its match
 * selects, or why it is not usable. The card, the chart regions and the inspector read it and derive nothing again.
 */
export interface BoundUse {
  use: Use;
  /** the snapshot of the query, the same object that the bind read: a refresh keeps the last good result */
  snapshot: QuerySnapshot;
  /** the series that the use selects for the cell, in the order of spec 3.7 */
  series: Series[];
  /** set when the use is not usable for the cell: an unknown refId, a missing attribute, a bad regex */
  problem?: { kind: StatusProblemKind; reason: string; attr?: string; detail?: string };
  /** set when the series have units that do not convert (spec 3.7) */
  mixed?: boolean;
  /** the matchers of the use with the attributes of the cell put in (I26); absent when the match fails */
  resolved?: ResolvedMatcher[];
  /** why the match fails, when the refId is unknown too: `problem` then names the unknown query */
  matchProblem?: { reason: string; detail?: string };
  /** the freshness limit of a status, row or chart use whose query is ready; absent with no limit */
  freshnessMs?: number;
  /** the cadence of the query that the freshness limit read */
  cadenceMs?: number;
  /**
   * a row or chart use: its series are stale at the time of the bind (spec 3.5 step 6). This is the freshness at
   * the bind only: a reader combines it with `staleAfter` and a clock, as the card and the chart layer do.
   */
  stale?: boolean;
  /** a row or chart use on a relative range: its series turn stale after this time (ms) */
  staleAfter?: number;
}

/**
 * What the bind found for one cell. A cell that binds has its effective class (`cls`) and its uses. A configured
 * cell that cannot bind has only the patch that paints it as unavailable.
 */
export interface BoundCell {
  /**
   * what the painter, the card, the legend and the problem list read; absent for an unmeasured link with nothing
   * to show
   */
  patch?: CellPatch;
  /** the uses of the cell (spec 3.2 step 4), each with its series */
  uses: BoundUse[];
  /** the class of the cell after its override */
  cls?: ResolvedClass;
  /** a bound edge: the capacity of each geometric direction, with the cell that gave an attribute (I25) */
  capacity?: { a2b: LinkCapacity; b2a: LinkCapacity };
  /** a bound edge: its measured end, also for an unmeasured link (I26) */
  measured?: MeasuredEnd;
  /** each name that the bind read from another cell, with the cell that gave it (I26); absent with no such name */
  inherited?: Map<string, AttrOrigin>;
  /** the YAML path of the `match` of the cell after its override */
  matchOrigin?: string;
}

export interface BindResult {
  /** cell id → what the bind found for the cell, in the order of the patches */
  cells: Map<string, BoundCell>;
  /**
   * class name → the ids of the cells whose `bind` names it, in the order of the index (spec 3.2 step 3), also a
   * cell with an invalid override
   */
  byClass: Map<string, string[]>;
  report: ReportEntry[];
  /** the sorted unique moments after which a status turns stale; the clock reads again after each */
  deadlines: number[];
}

/** The patches of the bound cells, in the order of the cells: the input of the painter, the legend and the problems. */
export function patchesOf(cells: ReadonlyMap<string, Pick<BoundCell, 'patch'>>): PatchMap {
  const patches: PatchMap = new Map();
  for (const [id, cell] of cells) {
    if (cell.patch) {
      patches.set(id, cell.patch);
    }
  }
  return patches;
}

/** The use of a cell at a use path (`classes.lan.rows[0].a2b`), with what the bind found for it. */
export function boundUse(cell: Pick<BoundCell, 'uses'> | undefined, path: UsePath): BoundUse | undefined {
  return cell?.uses.find((u) => u.use.path === path);
}

/** The reason of the cells that cannot bind (spec 2.5 step 4). */
export const INVALID_BINDING = 'Binding is not valid';
/** The most label sets of one `orphan-series` entry (spec 4). */
const ORPHAN_CAP = 50;

const NO_TARGET: QuerySnapshot = { state: 'empty' };
const NO_SERIES: Series[] = [];

const missingStatus = (reason: string, refId = '', kind?: StatusProblemKind, missingAttr?: string): Status => ({
  state: 'missing',
  text: NO_DATA_TEXT,
  refId,
  reason,
  ...(kind === undefined ? {} : { kind }),
  ...(missingAttr === undefined ? {} : { missingAttr }),
});

/** The stale status of a status whose oldest sample is past the freshness limit: it keeps the text of the value. */
const staleOf = (status: Status, stale: StaleAge): Status => ({
  state: 'stale',
  text: status.text,
  refId: status.refId,
  reason: 'Sample is stale',
  kind: 'stale',
  stale,
});

/** The series of one refId, read once per bind. */
interface Query {
  /** the query of the panel data: its snapshot, its cadence and whether it is an instant query */
  snapshot: PanelQuery;
  series: Series[];
  /** the series that at least one cell selects */
  selected: Set<Series>;
  /** the freshness limit of the last policy that a use of this query asked for (the cadence memo) */
  limit?: { policy: string; ms: number | undefined };
}

/** A match block of one refId, parsed once per bind, with its label-tuple map built on first use. */
interface Block {
  parsed: ParseResult;
  /** the labels of the `=` matchers (bare ones included), sorted; empty when the block has none */
  names: string[];
  tuples?: Map<string, Series[]>;
}

/**
 * Why a use is not usable for a cell: an unknown refId, a missing attribute, a bad regex, a block that does not
 * parse.
 */
type UseProblem = NonNullable<BoundUse['problem']>;

/**
 * What one use selects for one cell: the series, or why it selects none (`problem`) with the report entry of each
 * use that shares the selection. A block that does not parse has its `schema` entry from validateConfig already.
 */
interface Selection {
  series: Series[];
  resolved?: ResolvedMatcher[];
  problem?: UseProblem;
  entry?: (cls: string, path: UsePath) => CellsFree;
}

/**
 * The shared memo of one bind: the queries and the match blocks that it read, its report, the identity of the cells
 * and the deadlines. Each section function reads and fills it; no section holds state of its own.
 */
interface BindRun {
  index: CellIndex;
  ctx: BindContext;
  config: BindingConfig;
  panel: PanelQueries;
  report: Report;
  queries: Map<string, Query>;
  blocks: Map<string, Block>;
  regexCache: ReturnType<typeof createRegexCache>;
  identity: ReturnType<typeof createIdentity>;
  /**
   * The ends and owners, read on the first cell that lacks an own attribute or reads `${from.…}`/`${to.…}`
   * (spec 7.2).
   */
  ends: () => EndContext;
  deadlines: Set<number>;
}

/** One bound cell while the sections of its patch run. */
interface CellRun {
  meta: CellMeta;
  eff: ResolvedClass;
  uses: BoundUse[];
  /** the attributes of the cell: own, from an owner or from the measured end */
  attr: (name: string) => string | undefined;
  /** the measured end of an edge */
  end?: MeasuredEnd;
  /** the names that each match block of an edge needs */
  required?: Map<MatchBlock, readonly string[]>;
}

function seriesInfo(series: Series, field: Field = series.field): SeriesInfo {
  return {
    refId: series.refId,
    name: field.name,
    labels: series.labels,
    field,
    values: series.values.filter((v): v is number => v !== null),
    times: series.times.filter((_, i) => series.values[i] !== null),
    frame: { length: series.times.length, fields: [field] },
  };
}

/**
 * A use that expects one series (the table of spec 3.7), with the `reduce` that declares N series as expected:
 * the text, a `value` or `updown` row or chart, a link direction and a capacity. Undefined for the status and a
 * `history` row or chart.
 */
function expectsOne(use: Use, eff: ResolvedClass): { reduce?: string } | undefined {
  switch (use.kind) {
    case 'status':
      return undefined;
    case 'text':
      return { reduce: eff.text?.reduce };
    case 'up':
    case 'down':
    case 'capacity':
      return {};
    default:
      return use.row?.kind === 'value' || use.row?.kind === 'updown' ? { reduce: use.row.reduce } : undefined;
  }
}

/** True when the query of the use gave an answer: its series, or none. */
const answered = (u: BoundUse) => u.snapshot.state === 'ready' || u.snapshot.state === 'empty';

function queryOf(run: BindRun, refId: string): Query {
  let found = run.queries.get(refId);
  if (found) {
    return found;
  }
  const snapshot = run.panel.query(refId);
  found = { snapshot, series: snapshot.series, selected: new Set() };
  if (snapshot.state === 'error') {
    run.report.once({ kind: 'query-unavailable', refId, state: 'error', message: snapshot.message });
  } else if (snapshot.state === 'loading') {
    run.report.once({ kind: 'query-unavailable', refId, state: 'loading', message: 'Loading data' });
  }
  snapshot.report.forEach((entry) => run.report.once(entry));
  run.queries.set(refId, found);
  return found;
}

function blockOf(run: BindRun, use: Use): Block {
  const key = JSON.stringify([use.refId, use.match]);
  let block = run.blocks.get(key);
  if (!block) {
    const parsedBlock = parseMatchBlock(use.match, use.path);
    const names = parsedBlock.ok
      ? [...new Set(parsedBlock.block.matchers.filter((m) => m.op === '=').map((m) => m.label))].sort()
      : [];
    block = { parsed: parsedBlock, names };
    run.blocks.set(key, block);
  }
  return block;
}

/** Spec 2.4 steps 4–8 for one cell: the label-tuple map first when the block has `=` matchers, then the test. */
function select(run: BindRun, use: Use, attr: CellRun['attr'], series: Series[], selected: Set<Series>): Selection {
  const block = blockOf(run, use);
  if (!block.parsed.ok) {
    return { series: [], problem: { kind: 'invalid-binding', reason: INVALID_BINDING } };
  }
  const resolved = resolveBlock(block.parsed.block, attr, run.regexCache);
  if (!resolved.ok) {
    if (resolved.kind === 'missing-attr') {
      const name = resolved.attr;
      return {
        series: [],
        problem: { kind: 'missing-attr', reason: `Missing attribute ${name}`, attr: name },
        entry: (cls, path) => ({ kind: 'missing-attr', cls, path, attr: name }),
      };
    }
    const { text, message } = resolved;
    return {
      series: [],
      problem: { kind: 'matcher-error', reason: 'Matcher error', detail: message },
      entry: (cls, path) => ({ kind: 'matcher-error', cls, path, text, message }),
    };
  }
  let candidates = series;
  if (block.names.length && resolved.equality) {
    if (!block.tuples) {
      block.tuples = new Map();
      for (const s of series) {
        const key = equalityKey(s.labels, block.names);
        const same = block.tuples.get(key);
        if (same) {
          same.push(s);
        } else {
          block.tuples.set(key, [s]);
        }
      }
    }
    candidates = block.tuples.get(JSON.stringify(block.names.map((n) => resolved.equality!.get(n) ?? ''))) ?? [];
  }
  const found = candidates.filter((s) => resolved.test(s.labels));
  found.forEach((s) => selected.add(s));
  return { series: found, resolved: resolved.resolved };
}

/**
 * The uses of one cell (spec 3.2 step 4). An edge first finds its measured end from the names that its match blocks
 * need (I7): the end plans the feed of each use, and an unmeasured link drops the uses that depend on an end.
 */
function listCellUses(
  run: BindRun,
  meta: CellMeta,
  eff: ResolvedClass
): Pick<CellRun, 'end' | 'required'> & { uses: Use[] } {
  const uses = listUses(meta, eff);
  if (!meta.isEdge) {
    return { uses };
  }
  const required = new Map<MatchBlock, readonly string[]>();
  for (const use of uses) {
    const parsed = blockOf(run, use).parsed;
    required.set(use.match, parsed.ok ? parsed.block.requiredAttrs : []);
  }
  const needs = identityNames(meta, [...required.values()]);
  const end = run.identity.measure(meta, needs);
  if (end.end === 'none') {
    run.report.cell({ kind: 'unmeasured-link', cls: eff.name, attrs: needs }, meta.id);
  }
  return { uses: listUses(meta, eff, planUses(meta, required, end)), end, required };
}

/** `no-series`, `many-series` and `unit-mismatch` of one use of a ready query (spec 3.7, 4). */
function checkCount(run: BindRun, eff: ResolvedClass, cellId: string, bound: BoundUse): void {
  const cls = eff.name;
  const use = bound.use;
  const count = bound.series.length;
  if (count === 0) {
    run.report.cell({ kind: 'no-series', cls, use: use.path, refId: use.refId }, cellId);
    return;
  }
  if (count > 1 && use.kind !== 'status' && use.kind !== 'capacity') {
    const units = reduceAcross(bound.series, 'sum');
    if ('mismatch' in units) {
      bound.mixed = true;
      run.report.cell({ kind: 'unit-mismatch', cls, use: use.path, units: units.mismatch }, cellId);
    }
  }
  const one = expectsOne(use, eff);
  if (count > 1 && one && one.reduce === undefined) {
    run.report.manySeries(cls, use.path, cellId, count, use.refId);
  }
}

/**
 * An edge with an identity at both ends whose dependent uses all select nothing: the other end may be the right
 * one.
 */
function checkAmbiguous(run: BindRun, cell: CellRun): void {
  if (cell.end?.reason !== 'both') {
    return;
  }
  const dependent = cell.uses.filter((u) => !isEndFree(cell.meta, cell.required!.get(u.use.match)!));
  if (dependent.length && dependent.every((u) => !u.problem && answered(u) && !u.series.length)) {
    run.report.cell({ kind: 'end-ambiguous', cls: cell.eff.name }, cell.meta.id);
  }
}

/** An updown row or chart shares one numeric scale across both uses: their units must convert (spec 3.7). */
function checkUpdownUnits(run: BindRun, cell: CellRun): void {
  for (const first of cell.uses) {
    if (first.use.row?.kind !== 'updown' || !first.use.path.endsWith('.a2b')) {
      continue;
    }
    const base = first.use.path.replace(/\.a2b$/, '');
    const partner = cell.uses.find((u) => u.use.path === `${base}.b2a`);
    if (!partner || first.problem || partner.problem || !first.series.length || !partner.series.length) {
      continue;
    }
    const units = reduceAcross([...first.series, ...partner.series], 'sum');
    if ('mismatch' in units) {
      run.report.cell({ kind: 'unit-mismatch', cls: cell.eff.name, use: base, units: units.mismatch }, cell.meta.id);
    }
  }
}

/**
 * The uses of one cell with the series that each selects (spec 3.2 steps 4–8), and the report entries of the
 * selection: `unmeasured-link`, `unknown-ref`, `missing-attr`, `matcher-error`, `no-series`, `many-series`,
 * `unit-mismatch` and `end-ambiguous`. The other sections read the result and select nothing.
 */
function selectUses(run: BindRun, meta: CellMeta, eff: ResolvedClass): CellRun {
  const cls = eff.name;
  const listed = listCellUses(run, meta, eff);
  const attr = run.identity.attr(meta);
  const { panel } = run;
  // One use needs no memo of its selection.
  const selections = listed.uses.length > 1 ? new Map<string, Selection>() : undefined;
  const uses = listed.uses.map((use): BoundUse => {
    const unknown = panel.hasTargets && !panel.has(use.refId);
    const q = unknown ? undefined : queryOf(run, use.refId);
    const key = selections && JSON.stringify([use.refId, use.match]);
    let selection = key === undefined ? undefined : selections!.get(key);
    if (!selection) {
      selection = q ? select(run, use, attr, q.series, q.selected) : select(run, use, attr, NO_SERIES, new Set());
      if (key !== undefined) {
        selections!.set(key, selection);
      }
    }
    if (!q) {
      run.report.once({ kind: 'unknown-ref', cls, path: use.path, refId: use.refId });
      const failed = selection.problem;
      return {
        use,
        snapshot: NO_TARGET,
        series: [],
        problem: { kind: 'unknown-query', reason: 'Unknown query' },
        ...(selection.resolved ? { resolved: selection.resolved } : {}),
        ...(failed
          ? { matchProblem: { reason: failed.reason, ...(failed.detail ? { detail: failed.detail } : {}) } }
          : {}),
      };
    }
    const bound: BoundUse = { use, snapshot: q.snapshot, series: selection.series };
    if (selection.problem) {
      bound.problem = selection.problem;
    } else {
      bound.resolved = selection.resolved;
    }
    if (selection.entry) {
      run.report.cell(selection.entry(cls, use.path), meta.id);
    } else if (!selection.problem && answered(bound)) {
      checkCount(run, eff, meta.id, bound);
    }
    if (use.kind === 'row' || use.kind === 'chart') {
      rowStale(run, eff, q, bound);
    }
    return bound;
  });
  const cell: CellRun = { meta, eff, uses, attr, end: listed.end, required: listed.required };
  checkAmbiguous(run, cell);
  checkUpdownUnits(run, cell);
  return cell;
}

/** The freshness limit of a use of the query: the policy of the class, else of the config, at the query cadence. */
function limitOf(run: BindRun, q: Query, eff: ResolvedClass): number | undefined {
  const policy = eff.freshness ?? run.config.freshness;
  if (q.limit?.policy !== policy) {
    q.limit = { policy, ms: freshnessMs(policy, q.snapshot.cadenceMs) };
  }
  return q.limit.ms;
}

/**
 * The stale check of a use whose query is ready (spec 3.5). The use keeps the limit and the cadence that the check
 * read, so no reader finds them a second time.
 */
function staleCheckOf(run: BindRun, eff: ResolvedClass, q: Query, bound: BoundUse): ReturnType<typeof staleCheck> {
  const limitMs = limitOf(run, q, eff);
  if (limitMs !== undefined) {
    bound.freshnessMs = limitMs;
    bound.cadenceMs = q.snapshot.cadenceMs;
  }
  return staleCheck(bound.series, {
    range: () => run.panel.range,
    freshnessMs: limitMs,
    instant: q.snapshot.instant,
  });
}

/**
 * Spec 3.5 step 6: a row or a chart is stale when one of its series is stale. A relative range gives the time after
 * which it turns stale: the card and the chart region read the clock, the bind gets no deadline.
 */
function rowStale(run: BindRun, eff: ResolvedClass, q: Query, bound: BoundUse): void {
  if (bound.problem || bound.snapshot.state !== 'ready') {
    return;
  }
  const check = staleCheckOf(run, eff, q, bound);
  if (check.stale) {
    bound.stale = true;
  }
  if (check.deadline !== undefined) {
    bound.staleAfter = check.deadline;
  }
}

/**
 * The status of a cell from its status use (spec 3.4), and its stale state (spec 3.5). `value` is the status of the
 * value, before the stale check: a template reads its text. `status` is what the cell shows; a relative range gives
 * `staleAfter` and a deadline to the clock. A ready selection with partial coverage still checks its finite samples:
 * stale ranks above missing (3.4). Series with no finite value give no age, so an all-null selection stays missing.
 */
function statusOf(
  run: BindRun,
  cell: CellRun,
  bound: BoundUse
): { value: Status; status: Status; staleAfter?: CellPatch['staleAfter'] } {
  const { refId } = bound.use;
  if (bound.problem) {
    const value = missingStatus(bound.problem.reason, refId, bound.problem.kind, bound.problem.attr);
    return { value, status: value };
  }
  const value = statusOfUse(bound.snapshot, bound.series, {
    refId,
    missing: cell.eff.missing ?? 'nodata',
    theme: run.ctx.theme,
  });
  if (bound.snapshot.state !== 'ready') {
    return { value, status: value };
  }
  const check = staleCheckOf(run, cell.eff, queryOf(run, refId), bound);
  if (check.reason !== undefined) {
    return { value, status: missingStatus(check.reason, refId, 'missing-timestamp') };
  }
  const limitMs = bound.freshnessMs;
  // no sample with a time, or no limit: nothing is stale and the clock gets no deadline
  if (check.oldest === undefined || limitMs === undefined) {
    return { value, status: value };
  }
  const age: StaleAge = {
    sampleAt: check.oldest,
    freshnessMs: limitMs,
    relativeRange: check.relative ?? true,
    ...(check.lag === undefined ? {} : { lagMs: check.lag }),
  };
  if (check.stale) {
    return { value, status: staleOf(value, age) };
  }
  if (check.deadline !== undefined) {
    run.deadlines.add(check.deadline);
    return { value, status: value, staleAfter: { at: check.deadline, status: staleOf(value, age) } };
  }
  return { value, status: value };
}

/** The value on the cell (D10): the reduce across the series, formatted with the display of the first series. */
function textOf(run: BindRun, bound: BoundUse, text: NonNullable<ResolvedClass['text']>): TextState {
  const nodata: TextState = { status: 'nodata', text: NO_DATA_TEXT };
  if (bound.problem || bound.mixed || bound.snapshot.state !== 'ready' || !bound.series.length) {
    return nodata;
  }
  const first = bound.series[0];
  const reduced = reduceAcross(bound.series, text.reduce ?? defaultReduce(first.field.config.unit));
  if ('mismatch' in reduced || reduced.value === null) {
    return nodata;
  }
  const display = run.ctx.display(seriesInfo(first, shownField(first.field, text)), reduced.value);
  return { status: 'ok', text: formattedValueToString(display), value: reduced.value, display };
}

/** A use that reads the capacity of a link: a half, a `capacity` query, an `updown` row or chart. */
function needsCapacity(u: BoundUse): boolean {
  const { kind, row } = u.use;
  return kind === 'up' || kind === 'down' || kind === 'capacity' || row?.kind === 'updown';
}

/**
 * I25: the capacity of each geometric direction of one link, once for each bound edge. The `capacity` refIds come
 * from the `capacity` uses in the list of the edge: a dropped use is "no query". The end cell is read lazily.
 */
function capacityOf(run: BindRun, cell: CellRun): { a2b: LinkCapacity; b2a: LinkCapacity } {
  const { meta, eff, end } = cell;
  const capacityUses = cell.uses.filter((u) => u.use.kind === 'capacity');
  const refIdOf = (suffix: string) => capacityUses.find((u) => u.use.path.endsWith(suffix))?.use.refId;
  const capacityQuery = !capacityUses.length
    ? undefined
    : typeof eff.capacity === 'string'
      ? capacityUses[0].use.refId
      : { a2b: refIdOf('.a2b')!, b2a: refIdOf('.b2a')! };
  const speedSeries = (refId: string) => {
    const u = capacityUses.find((c) => c.use.refId === refId);
    return u && !u.problem ? { snapshot: u.snapshot, series: u.series } : { snapshot: NO_TARGET, series: [] };
  };
  const measuredAt = end?.end === 'source' || end?.end === 'target' ? end.end : undefined;
  const linkCapacity = capacity({
    capacity: capacityQuery,
    cap: meta.attrs.cap,
    capacityAttr: meta.attrs.capacity,
    series: speedSeries,
    cls: eff.name,
    cellId: meta.id,
    end:
      end && measuredAt
        ? () => {
            const found = endCap(meta, end, run.ends());
            return found && { ...found, at: measuredAt };
          }
        : undefined,
  });
  linkCapacity.report.forEach((entry) => run.report.cells(entry));
  return { a2b: linkCapacity.a2b, b2a: linkCapacity.b2a };
}

function halfOf(run: BindRun, bound: BoundUse, cap: LinkCapacity): HalfState {
  if (bound.problem || bound.mixed) {
    return {
      status: 'unbound',
      color: noDataColor(run.ctx.theme),
      width: run.ctx.linkWidth.min,
      label: 'unavailable',
      stepIndex: -1,
    };
  }
  return halfState(directionHistory(bound), bound.use.refId, cap, run.ctx).state;
}

/** Spec 3.8: the feed of each half (`linkFeeds`), its capacity (`capacityOf`) and its state (`halfState`). */
function linkOf(
  run: BindRun,
  cell: CellRun,
  capacity: { a2b: LinkCapacity; b2a: LinkCapacity }
): NonNullable<CellPatch['link']> {
  const { eff } = cell;
  const link: NonNullable<CellPatch['link']> = { labelMode: eff.linkLabel ?? 'none', arrow: eff.arrow ?? 'point' };
  for (const dir of ['a2b', 'b2a'] as const) {
    const bound = cell.uses.find(
      ({ use }) => (use.kind === 'up' || use.kind === 'down') && linkFeeds(use.end, 'up', 'down')[dir] === use.kind
    );
    if (bound) {
      link[dir] = halfOf(run, bound, capacity[dir]);
    }
  }
  return link;
}

/**
 * The scope of the templates of a cell (spec 3.3): its attributes and those of the edge ends. `labels` and `value`
 * are set only when the status use selects exactly one series; `value` needs a status with a value.
 */
function scopeOf(cell: CellRun, statusUse: BoundUse | undefined, value: Status | undefined): TemplateScope {
  const { attr } = cell;
  const scope: TemplateScope = { attr, from: (n) => attr(`from.${n}`), to: (n) => attr(`to.${n}`) };
  if (statusUse?.series.length === 1) {
    scope.labels = statusUse.series[0].labels;
    if (value && value.reason === undefined) {
      scope.value = value.text;
    }
  }
  return scope;
}

/**
 * The templates of a cell (spec 3.3): the URL and its title, the `metadata` and `drilldown` rows, the `url` of a
 * row. A template that reads an attribute the cell lacks gives `missing-attr`; `${labels.x}` or `${value}` with no
 * single status series gives `template-unresolved`. Such an item is not shown. `quiet` names the attributes that an
 * unmeasured link reported already; `suppressUnresolved` holds back `template-unresolved` while the status query has
 * no data.
 */
function templatesOf(
  run: BindRun,
  cell: CellRun,
  scope: TemplateScope,
  quiet: readonly string[],
  suppressUnresolved: boolean
): { urls: LinkTarget[]; rows: RowSlot[] } {
  const { meta, eff } = cell;
  const cls = eff.name;
  const { replaceVariables } = run.ctx;
  /** The report entries of one resolved template; true when the cell fills each placeholder. */
  const reports = (r: { missing: string[]; unresolved: string[] }, path: string): boolean => {
    r.missing
      .filter((name) => !quiet.includes(name))
      .forEach((name) => run.report.cell({ kind: 'missing-attr', cls, path, attr: name }, meta.id));
    if (r.unresolved.length && !suppressUnresolved) {
      run.report.cell({ kind: 'template-unresolved', cls, path }, meta.id);
    }
    return !r.missing.length && !r.unresolved.length;
  };
  // one substitution gives the text and the diagnostics of a URL or a title
  const link = (text: string, place: 'url' | 'title', path: string): string | null => {
    const r = resolveLink(text, place, scope, replaceVariables);
    reports(r, path);
    return r.text;
  };
  const title = (text: string | undefined, path: string): string | null | undefined =>
    text === undefined ? undefined : link(text, 'title', path);
  const url = (text: string, path: string): string | null => link(text, 'url', path);
  const urls: LinkTarget[] = [];
  if (eff.url !== undefined) {
    const href = url(eff.url, fieldPath(eff, 'url'));
    const label = title(eff.urlTitle, fieldPath(eff, 'urlTitle'));
    if (href !== null) {
      urls.push({
        url: href,
        ...(typeof label === 'string' ? { title: label } : {}),
        ...(eff.urlNewTab === false ? { newTab: false } : {}),
      });
    }
  }
  // the link of a row that is not a drilldown: a URL that does not resolve drops the link, the row stays
  const rowLink = (row: { url?: string; newTab?: boolean }, path: string): Pick<RowSlot, 'url' | 'newTab'> => {
    const href = row.url === undefined ? null : url(row.url, `${path}.url`);
    return href === null ? {} : { url: href, ...(row.newTab === false ? { newTab: false } : {}) };
  };
  const rows = eff.rows.flatMap((row): RowSlot[] => {
    const path = row.origin;
    if (row.kind === 'metadata') {
      const r = resolveTemplate(row.text, scope);
      return reports(r, `${path}.text`)
        ? [{ path, kind: row.kind, label: row.label, text: r.text, ...rowLink(row, path) }]
        : [];
    }
    if (row.kind === 'drilldown') {
      const label = title(row.label, `${path}.label`);
      const href = url(row.url, `${path}.url`);
      if (href === null || label === null) {
        return [];
      }
      return [
        {
          path,
          kind: row.kind,
          url: href,
          ...(label === undefined ? {} : { label }),
          ...(row.newTab === false ? { newTab: false } : {}),
        },
      ];
    }
    return cell.uses.some(({ use }) => use.path === path || use.path === `${path}.a2b`)
      ? [{ path, kind: row.kind, ...rowLink(row, path) }]
      : [];
  });
  return { urls, rows };
}

/** One cell of a class with a match: its uses, then each section of its patch, in the order of the report. */
function bindCell(run: BindRun, meta: CellMeta, eff: ResolvedClass): BoundCell {
  const cell = selectUses(run, meta, eff);
  const { uses, end } = cell;
  const patch: CellPatch = { cellId: meta.id, urls: [] };
  const statusUse = uses.find((u) => u.use.kind === 'status');
  const status = statusUse && statusOf(run, cell, statusUse);
  const scope = scopeOf(cell, statusUse, status?.value);
  if (status) {
    if (status.staleAfter) {
      patch.staleAfter = status.staleAfter;
    }
    patch.status = status.status;
  }
  const textUse = uses.find((u) => u.use.kind === 'text');
  if (textUse && eff.text) {
    patch.text = textOf(run, textUse, eff.text);
  }
  const capacity = meta.isEdge && uses.some(needsCapacity) ? capacityOf(run, cell) : undefined;
  if (meta.isEdge && uses.some(({ use }) => use.kind === 'up' || use.kind === 'down')) {
    patch.link = linkOf(run, cell, capacity!);
  }
  // Do not emit template-unresolved when the status query failed, is loading, or returned no data.
  const statusUnavailable =
    !!statusUse &&
    (statusUse.snapshot.state === 'error' ||
      statusUse.snapshot.state === 'loading' ||
      (!statusUse.problem && statusUse.series.length === 0));
  const unmeasured = end?.end === 'none';
  const { urls, rows } = templatesOf(run, cell, scope, unmeasured ? end.needs : [], statusUnavailable);
  patch.urls = urls;
  patch.rows = rows;
  return {
    // an unmeasured link with no use, no link and no row shows nothing
    patch: unmeasured && !uses.length && !urls.length && !rows.length ? undefined : patch,
    uses,
    cls: eff,
    capacity,
    measured: end,
    // the editor reads these; the bind found them already, so they cost a reference each
    inherited: run.identity.inherited.get(meta.id),
    matchOrigin: eff.origins.match,
  };
}

/** The patch of a configured cell that cannot bind: the no-data colour and a `missing` status with the reason. */
function unavailablePatch(run: BindRun, meta: CellMeta, reason: string, kind: StatusProblemKind): CellPatch {
  return {
    cellId: meta.id,
    urls: [],
    unavailable: { reason, color: noDataColor(run.ctx.theme) },
    status: missingStatus(reason, '', kind),
  };
}

/** `orphan-series` (spec 4): the series of each query of the bind that no cell selects. */
function reportOrphans(run: BindRun): void {
  for (const [refId, q] of run.queries) {
    const orphans = q.series.filter((s) => !q.selected.has(s));
    if (orphans.length) {
      run.report.once({
        kind: 'orphan-series',
        refId,
        labels: orphans.slice(0, ORPHAN_CAP).map((s) => s.labels),
        more: Math.max(0, orphans.length - ORPHAN_CAP),
      });
    }
  }
}

/**
 * The bind (spec 3.2 steps 3–12, 3.6–3.8, 4). It groups the cells by `bind`, lists the uses of each cell from its
 * effective class, selects the series of each use, and gives one record for each cell (its patch and its bound uses),
 * the match report and the stale deadlines. The clock is not an input: `atClock` applies the deadlines. The cells of
 * an invalid class, of an unknown class, of an abstract class and the cell of an invalid override are unavailable.
 */
export function bind(input: BindInput): BindResult {
  const { index, ctx } = input;
  const { parsed, classes } = input.validated;
  const report = new Report(input.validated.report);
  const cells = new Map<string, BoundCell>();
  const byClass = new Map<string, string[]>();
  const config = parsed.config;
  if (!config) {
    return { cells, byClass, report: report.entries, deadlines: [] };
  }
  let endContext: EndContext | undefined;
  const ends = (): EndContext => {
    if (!endContext) {
      const found = endContextOf(input.xml, index);
      found.report.forEach((entry) => report.once(entry));
      endContext = found;
    }
    return endContext;
  };
  const run: BindRun = {
    index,
    ctx,
    config,
    panel: panelQueries(input.data, input.settled),
    report,
    queries: new Map(),
    blocks: new Map(),
    regexCache: createRegexCache(),
    identity: createIdentity(ends),
    ends,
    deadlines: new Set(),
  };
  const unavailable = (meta: CellMeta, reason: string, kind: StatusProblemKind) =>
    cells.set(meta.id, { patch: unavailablePatch(run, meta, reason, kind), uses: [] });

  // 3.2 step 3: group the cells by `bind`. A cell with an invalid override does not bind, but its class has a cell.
  const cellsOf = new Map<string, CellMeta[]>();
  const withCells = new Set<string>();
  for (const { meta } of index.values()) {
    const bind = meta.attrs.bind;
    if (bind !== undefined) {
      // A cell uses each ancestor, but belongs directly to the class that its `bind` names.
      for (const name of classes.get(bind)?.chain ?? [bind]) {
        withCells.add(name);
      }
      if (classes.has(bind)) {
        const ids = byClass.get(bind);
        if (ids) {
          ids.push(meta.id);
        } else {
          byClass.set(bind, [meta.id]);
        }
      }
    }
    if (parsed.invalidOverrides.has(meta.id)) {
      unavailable(meta, INVALID_BINDING, 'invalid-binding');
    } else if (bind === undefined) {
      continue;
    } else if (classes.has(bind)) {
      const same = cellsOf.get(bind);
      if (same) {
        same.push(meta);
      } else {
        cellsOf.set(bind, [meta]);
      }
    } else if (parsed.invalidClasses.has(bind)) {
      unavailable(meta, INVALID_BINDING, 'invalid-binding');
    } else {
      report.cell({ kind: 'unknown-class', bind }, meta.id);
      unavailable(meta, 'Unknown class', 'unknown-class');
    }
  }
  for (const cellId of [...Object.keys(config.overrides), ...parsed.invalidOverrides.keys()]) {
    if (!index.has(cellId)) {
      report.once({ kind: 'unknown-override', cellId });
    }
  }
  for (const [name, cls] of classes) {
    if (!cls.abstract && !withCells.has(name)) {
      report.once({ kind: 'class-no-cells', cls: name });
    }
  }

  for (const [name, metas] of cellsOf) {
    for (const meta of metas) {
      const eff = effectiveClass(classes.get(name)!, config.overrides[meta.id], meta.id);
      if (eff.abstract) {
        report.cell({ kind: 'class-no-match', cls: name }, meta.id);
        unavailable(meta, 'The class has no match', 'class-no-match');
        continue;
      }
      if (!meta.isEdge) {
        for (const field of LINK_FIELDS) {
          if (eff[field] !== undefined) {
            report.cell({ kind: 'unused-field', cls: name, field }, meta.id);
          }
        }
      }
      cells.set(meta.id, bindCell(run, meta, eff));
    }
  }

  reportOrphans(run);
  // the automatic Link speed widths need all the capacities of the panel
  if (autoSpeed(ctx.linkWidth)) {
    for (const [id, patch] of scaleSpeedWidths(patchesOf(cells), ctx.linkWidth)) {
      cells.get(id)!.patch = patch;
    }
  }
  return { cells, byClass, report: report.entries, deadlines: [...run.deadlines].sort((x, y) => x - y) };
}
