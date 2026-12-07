import type { ReportEntry } from '../binding/report';
import type { Use } from '../binding/uses';
import type { BindingConfig } from '../model/v4';
import { parsePath, yamlPath } from '../model/yamlPath';
import { formatLabels } from '../util/formatLabels';
import type { CellUses } from './problemCells';
import type { QueryInfo } from './queryFailures';
import {
  code,
  counted,
  ensurePeriod,
  exprSentence,
  have,
  lit,
  prose,
  queryRef,
  type ProblemDetailPart,
  type ProblemScope,
} from './types';

export { REPORT_KINDS } from '../binding/report';

/** The kind of a report entry. */
export type ReportKind = ReportEntry['kind'];
/** The report entry of one kind. An intersection, not `Extract`: one variant of `ReportEntry` has three kinds. */
export type EntryOf<K extends ReportKind> = ReportEntry & { kind: K };

/**
 * Where an entry shows:
 * - `problem`: a setup problem in the problem list (panel edit) and a row of the Match report.
 * - `match-report`: a row of the Match report only.
 * - `yaml-only`: a marker of the YAML text and a row of the Match report, never a problem.
 */
export type Audience = 'problem' | 'match-report' | 'yaml-only';

/** The severity of an entry: `info` is a Match report row that is not a warning and adds nothing to a tab count. */
export type EntrySeverity = 'error' | 'warning' | 'info';

/** The YAML place of a report entry (a path or a line) and its cells (spec 4). */
export interface EntryTarget {
  path?: string;
  line?: number;
  cells: string[];
}

/** What the text of an entry can use. Each field is optional: the Match report has no datasource names. */
export interface DescribeContext {
  /** The class that the row shows. Default: the class of the entry or of its YAML path. */
  cls?: string;
  /** The short label of the first use of a group (see `reportUse`). */
  shortPath?: string;
  /** The labels of all the uses of a group, comma-separated. */
  useLabel?: string;
  /** The YAML paths of a group with more than one use, in backticks and comma-separated. */
  paths?: string;
  config?: BindingConfig | null;
  /** The bound cells: the query of a use that names no refId of its own. */
  cells?: CellUses;
  /** The datasource and the expression of a query. Without it, `{q}` is `query {refId}`. */
  queryInfo?: (refId: string) => QueryInfo;
}

/** The catalogue row of one report kind. */
export interface KindSpec<K extends ReportKind> {
  audience: Audience;
  severity: EntrySeverity;
  scope: ProblemScope;
  /** The place of the group in the report: lower first. Default 4. */
  sortPriority?: number;
  /** The YAML place and the cells of the entry. */
  target(entry: EntryOf<K>): EntryTarget;
  /** The cause part of the group equality: two entries of one kind, class and cell set with equal causes group. */
  cause(entry: EntryOf<K>): unknown;
  /** The cause part of the identity across a refresh, when it differs from `cause` (no counts). */
  identityCause?(entry: EntryOf<K>): unknown;
  /** The short line: the problem list, the Match report and the YAML markers show it. */
  summary(entry: EntryOf<K>, ctx: DescribeContext): string;
  /** The cause and the fix: the problem list and the Match report show them. */
  details(entry: EntryOf<K>, ctx: DescribeContext): readonly ProblemDetailPart[];
}

export const classPath = (cls: string, ...rest: string[]) => yamlPath(['classes', cls, ...rest]);

/** The class of a path: `classes.<c>…` gives `c`. */
export function classOfPath(path: string | undefined): string | undefined {
  if (!path) {
    return undefined;
  }
  const [root, name] = parsePath(path);
  return root === 'classes' && typeof name === 'string' ? name : undefined;
}

/** Omit the displayed class on its own uses. Keep the source class on inherited uses and the full YAML target. */
export function reportUse(path: string, displayedClass: string | undefined, config?: BindingConfig | null): string {
  const parts = parsePath(path);
  const [root, name, field, index] = parts;
  if (root !== 'classes' || typeof name !== 'string') {
    return path;
  }
  const short = yamlPath(parts.slice(name === displayedClass ? 2 : 1)) || name;
  const label = field === 'rows' && typeof index === 'number' ? config?.classes[name]?.rows?.[index]?.label : undefined;
  return label ? `${short} (${label})` : short;
}

/** `query A (VictoriaMetrics)` with the datasource name when the context has it, else `query A`. */
const queryText = (ctx: DescribeContext, refId: string, capitalize = false) =>
  ctx.queryInfo ? queryRef(refId, ctx.queryInfo(refId), capitalize) : `${capitalize ? 'Query' : 'query'} ${refId}`;

const infoOf = (ctx: DescribeContext, refId: string | undefined) =>
  refId && ctx.queryInfo ? ctx.queryInfo(refId) : undefined;

/** The YAML path of an entry in backticks, or the paths of its group. */
const pathsOf = (ctx: DescribeContext, path: string) => ctx.paths ?? `\`${path}\``;

/** The class of an entry: its own, else the class of its YAML path. */
const classOf = (entry: ReportEntry) => ('cls' in entry ? entry.cls : classOfPath(entryTarget(entry).path));

/** Finds the first bound `Use` matching `usePath` among `cellIds`. */
function findUse(usePath: string, cellIds: readonly string[], cells: CellUses | undefined): Use | undefined {
  for (const id of cellIds) {
    const found = cells?.get(id)?.uses.find((u) => u.use.path === usePath)?.use;
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** True when the use of a `many-series` entry accepts `reduce` (`text`, `value`, `updown`), not link-only uses. */
function supportsReduce(entry: EntryOf<'many-series'>, cells: CellUses | undefined): boolean {
  const found = findUse(
    entry.use,
    entry.cells.map((c) => c.id),
    cells
  );
  if (found) {
    return found.kind !== 'up' && found.kind !== 'down' && found.kind !== 'capacity';
  }
  const field = parsePath(entry.use)[2];
  return field !== 'up' && field !== 'down' && field !== 'capacity';
}

/** Finds the missing parent name in the inheritance chain of `cls`, or undefined when unavailable. */
function unknownParentOf(cls: string, config: BindingConfig | null | undefined): string | undefined {
  if (!config?.classes) {
    return undefined;
  }
  const seen = new Set<string>([cls]);
  let cur: string | undefined = config.classes[cls]?.extends;
  while (cur !== undefined) {
    if (seen.has(cur)) {
      return undefined;
    }
    seen.add(cur);
    if (!Object.hasOwn(config.classes, cur)) {
      return cur;
    }
    cur = config.classes[cur]?.extends;
  }
  return undefined;
}

/** Details that are plugin prose only. */
const text = (s: string): ProblemDetailPart[] => [prose(s)];

const sorted = (values: readonly string[]) => [...new Set(values)].sort();

const extendsTarget = (entry: { cls: string }): EntryTarget => ({ path: classPath(entry.cls, 'extends'), cells: [] });

const capacityReason = (entry: EntryOf<'capacity-fallback'>, ctx: DescribeContext): ProblemDetailPart[] => {
  const querySentence = entry.refId ? ` Query: ${queryText(ctx, entry.refId)}.` : '';
  const middle = lit(`${querySentence}${exprSentence(infoOf(ctx, entry.refId))}`);
  const fallback = ' The panel uses `cap`, or shows the rate with no percent.';
  switch (entry.reason) {
    case 'no series':
      return [
        prose(`The speed query has no data for these links now.${fallback}`),
        middle,
        prose(' No action if the links are down.'),
      ];
    case 'many series':
      return [
        prose(`The speed query selects more than one series for a link.${fallback}`),
        middle,
        prose(` Add a label to \`classes.${entry.cls}.match\` so that each link gets one series.`),
      ];
    case 'not finite':
    case 'not positive':
      return [
        prose(`The speed query has no speed above 0 for these links now.${fallback}`),
        middle,
        prose(' No action if the links are down.'),
      ];
    case 'not a rate':
      return [
        prose(`The unit of the speed query is not a data rate.${fallback}`),
        middle,
        prose(' Set the field unit of the speed query to bit/s.'),
      ];
    default:
      return [
        prose('The speed query has no value for these links now ('),
        lit(entry.reason),
        prose(`).${fallback}`),
        middle,
      ];
  }
};

const classChain = { audience: 'problem', severity: 'error', scope: 'panel', target: extendsTarget } as const;

/**
 * Each report kind once: where it shows, its severity, its YAML place, its group cause, its short line and its details.
 * The type makes the table exhaustive: a new kind of `ReportEntry` does not compile until it has a row.
 *
 * The group equality has the kind, the class, the unordered cell set and `cause`. The identity across a refresh has
 * the kind, the class, the YAML place and `identityCause` (else `cause`).
 */
export const CATALOGUE: { [K in ReportKind]: KindSpec<K> } = {
  schema: {
    audience: 'problem',
    severity: 'error',
    scope: 'panel',
    target: (e) => ({ path: e.path, cells: [] }),
    cause: (e) => [e.path, e.message],
    summary: (e, ctx) => {
      const cls = ctx.cls ?? classOf(e);
      const shortPath = ctx.shortPath ?? reportUse(e.path, cls, ctx.config);
      return cls ? `Class "${cls}": ${shortPath} is not valid` : `Config setting ${e.path} is not valid`;
    },
    details: (e) => [lit(ensurePeriod(e.message)), prose(' Correct '), code(e.path), prose(' in the Bindings option.')],
  },
  yaml: {
    audience: 'yaml-only',
    severity: 'error',
    scope: 'panel',
    target: (e) => ({ line: e.line, cells: [] }),
    cause: (e) => [e.line, e.message],
    summary: (e) => `The YAML is not valid (line ${e.line})`,
    details: (e) => [lit(ensurePeriod(e.message)), prose(' Correct this line in the YAML.')],
  },
  'class-cycle': {
    ...classChain,
    cause: () => null,
    summary: (e) => `Class "${e.cls}" extends itself in a loop`,
    details: (e) =>
      text(
        `The inheritance chain at \`classes.${e.cls}.extends\` loops back to "${e.cls}". Change \`classes.${e.cls}.extends\` to break the loop.`
      ),
  },
  'class-unknown-parent': {
    ...classChain,
    cause: () => null,
    summary: (e) => `Class "${e.cls}" extends an unknown class`,
    details: (e, ctx) => {
      const parent = unknownParentOf(e.cls, ctx.config);
      const cause = parent
        ? `\`classes.${e.cls}.extends\` names "${parent}", and the config has no class with this name.`
        : `\`classes.${e.cls}.extends\` names a class that is not in \`classes\`.`;
      return text(`${cause} Correct the name in \`classes.${e.cls}.extends\`.`);
    },
  },
  'class-invalid-parent': {
    ...classChain,
    cause: () => null,
    summary: (e) => `Class "${e.cls}" extends a class that is not valid`,
    details: (e) =>
      text(
        `The parent class named by \`classes.${e.cls}.extends\` has a config error, so "${e.cls}" cannot bind. Correct the errors in the parent class first.`
      ),
  },
  'class-no-cells': {
    audience: 'problem',
    severity: 'warning',
    scope: 'panel',
    target: (e) => ({ path: classPath(e.cls), cells: [] }),
    cause: () => null,
    summary: (e) => `No cell uses class "${e.cls}"`,
    details: (e) =>
      text(
        `No cell in the diagram has the attribute \`bind\` with the value "${e.cls}" or with a class that extends "${e.cls}". Set \`bind\` to "${e.cls}" on the cells in draw.io.`
      ),
  },
  'class-no-match': {
    audience: 'problem',
    severity: 'error',
    scope: 'cell',
    target: (e) => ({ path: classPath(e.cls), cells: e.cellIds }),
    cause: () => null,
    summary: (e) => `Class "${e.cls}" has no match rule (${counted(e.cellIds.length, 'cell')})`,
    details: (e) => {
      const n = e.cellIds.length;
      return text(
        `${counted(n, 'cell')} ${n === 1 ? 'binds' : 'bind'} "${e.cls}", and \`classes.${e.cls}.match\` is absent and not inherited. Add a \`match\` block under \`classes.${e.cls}.match\`.`
      );
    },
  },
  'unknown-class': {
    audience: 'problem',
    severity: 'error',
    scope: 'cell',
    target: (e) => ({ cells: e.cellIds }),
    cause: (e) => e.bind,
    summary: (e) => {
      const n = e.cellIds.length;
      return `${counted(n, 'cell')} ${n === 1 ? 'uses' : 'use'} the unknown class "${e.bind}"`;
    },
    details: (e) =>
      text(
        `These cells have the attribute \`bind\` with the value "${e.bind}", and the config has no such class. Add \`classes.${e.bind}\` to the config.`
      ),
  },
  'unknown-override': {
    audience: 'problem',
    severity: 'warning',
    scope: 'panel',
    target: (e) => ({ path: yamlPath(['overrides', e.cellId]), cells: [] }),
    cause: (e) => e.cellId,
    summary: (e) => `Override "${e.cellId}": the diagram has no such cell`,
    details: (e) =>
      text(
        `The config has \`overrides.${e.cellId}\`, and the diagram has no cell with the id "${e.cellId}". Remove \`overrides.${e.cellId}\` from the config.`
      ),
  },
  'unknown-ref': {
    audience: 'problem',
    severity: 'error',
    scope: 'panel',
    sortPriority: 1,
    target: (e) => ({ path: e.path, cells: [] }),
    cause: (e) => e.refId,
    summary: (e) => `Class "${e.cls}" uses unknown query ${e.refId}`,
    details: (e, ctx) => {
      const paths = pathsOf(ctx, e.path);
      return text(
        `${paths} names query ${e.refId}. The panel has no query with this name. Change ${paths} to the name of a panel query.`
      );
    },
  },
  'missing-attr': {
    audience: 'problem',
    severity: 'error',
    scope: 'cell',
    sortPriority: 0,
    target: (e) => ({ path: e.path, cells: e.cellIds }),
    cause: (e) => e.attr,
    summary: (e) => {
      const n = e.cellIds.length;
      return `${counted(n, 'cell')} ${have(n)} no attribute "${e.attr}"`;
    },
    details: (e, ctx) => {
      const paths = pathsOf(ctx, e.path);
      const action = e.attr.startsWith('__')
        ? `To use a Grafana global variable, write $${e.attr} instead of \${${e.attr}} at ${paths}.`
        : `Add "${e.attr}" to these cells in draw.io.`;
      return text(`${paths} reads the cell attribute "${e.attr}", and these cells do not have it. ${action}`);
    },
  },
  'matcher-error': {
    audience: 'problem',
    severity: 'error',
    scope: 'cell',
    sortPriority: 2,
    target: (e) => ({ path: e.path, cells: e.cellIds }),
    cause: (e) => [e.text, e.message],
    summary: (e) => `Class "${e.cls}": a regex is not valid (${counted(e.cellIds.length, 'cell')})`,
    details: (e, ctx) => [
      prose('The regex '),
      code(e.text),
      prose(` at ${pathsOf(ctx, e.path)} is not valid: `),
      lit(ensurePeriod(e.message)),
      prose(' Write the regex in PromQL (RE2) syntax.'),
    ],
  },
  'template-unresolved': {
    audience: 'problem',
    severity: 'warning',
    scope: 'cell',
    target: (e) => ({ path: e.path, cells: e.cellIds }),
    cause: () => null,
    summary: (e) => `${counted(e.cellIds.length, 'cell')}: a link or a text has no value to show`,
    details: (e, ctx) =>
      text(
        `${pathsOf(ctx, e.path)} uses \`\${value}\` or \`\${labels.…}\`. These need one series of the \`status\` query for each cell. Change \`classes.${e.cls}.match\` so that each cell gets one series.`
      ),
  },
  'query-unavailable': {
    // A failed query is a data problem of its own (`queryFailures`); a query with no result yet is no problem.
    audience: 'match-report',
    severity: 'warning',
    scope: 'panel',
    target: () => ({ cells: [] }),
    cause: (e) => [e.refId, e.state, e.message],
    summary: (e) => `${e.refId}: ${e.message}`,
    details: () => [],
  },
  'unmeasured-link': {
    audience: 'match-report',
    severity: 'info',
    scope: 'cell',
    sortPriority: 5,
    target: (e) => ({ path: classPath(e.cls), cells: e.cellIds }),
    cause: (e) => sorted(e.attrs),
    summary: (e) => {
      const n = e.cellIds.length;
      return `${counted(n, 'link')} ${have(n)} no measured end`;
    },
    details: (e) =>
      e.attrs.length
        ? [
            prose('No end of these links has '),
            lit(e.attrs.join(', ')),
            prose('. Add the attributes in draw.io if the links need data.'),
          ]
        : [],
  },
  'end-ambiguous': {
    audience: 'problem',
    severity: 'warning',
    scope: 'cell',
    target: (e) => ({ path: classPath(e.cls), cells: e.cellIds }),
    cause: () => null,
    summary: (e) => {
      const n = e.cellIds.length;
      return `${counted(n, 'link')} ${n === 1 ? 'gets' : 'get'} no data from ${n === 1 ? 'its' : 'their'} source end`;
    },
    details: () =>
      text(
        'The two ends of these links can give the data, and the panel uses the source end. The queries have no data for the source end. If the target end has the counters, set `at=target` on the links (select "Use the target end" in "Edit bindings").'
      ),
  },
  'no-series': {
    audience: 'problem',
    severity: 'warning',
    scope: 'cell',
    sortPriority: 3,
    target: (e) => ({ path: e.use, cells: e.cellIds }),
    cause: (e) => e.refId ?? null,
    summary: (e, ctx) => {
      const n = e.cellIds.length;
      const label = ctx.useLabel || reportUse(e.use, e.cls, ctx.config);
      return `${counted(n, 'cell')} ${n === 1 ? 'gets' : 'get'} no data: class "${e.cls}", ${label}`;
    },
    details: (e, ctx) => {
      const refId = e.refId ?? findUse(e.use, e.cellIds, ctx.cells)?.refId;
      const ofQuery = refId ? ` of ${queryText(ctx, refId)}` : '';
      const paths = pathsOf(ctx, e.use);
      return [
        prose(`${paths} selects no series`),
        lit(`${ofQuery} for these cells.${exprSentence(infoOf(ctx, refId))}`),
        prose(` Compare the labels in the \`match\` of ${paths} with the attributes of the cells.`),
      ];
    },
  },
  'many-series': {
    audience: 'problem',
    severity: 'warning',
    scope: 'cell',
    target: (e) => ({ path: e.use, cells: e.cells.map((c) => c.id) }),
    cause: (e) => [
      e.refId ?? null,
      e.cells.map(({ id, count }) => [id, count] as const).sort(([a], [b]) => a.localeCompare(b)),
    ],
    identityCause: () => null,
    summary: (e, ctx) => {
      const n = e.cells.length;
      const label = ctx.useLabel || reportUse(e.use, e.cls, ctx.config);
      return `${counted(n, 'cell')} ${n === 1 ? 'gets' : 'get'} several series: class "${e.cls}", ${label}`;
    },
    details: (e, ctx) => {
      const refId =
        e.refId ??
        findUse(
          e.use,
          e.cells.map((c) => c.id),
          ctx.cells
        )?.refId;
      const shown = e.cells.slice(0, 3).map((c) => `${c.id}: ${c.count}`);
      const more = e.cells.length - shown.length;
      const cellCounts = more > 0 ? `${shown.join(', ')}, and ${more} more` : shown.join(', ');
      const paths = pathsOf(ctx, e.use);
      const action = supportsReduce(e, ctx.cells)
        ? `Add \`reduce\` (\`sum\`, \`max\`, or \`mean\`) to ${paths}.`
        : `Add a label to the \`match\` so that each link gets one series.`;
      return [
        prose(`${paths} needs one series for each cell, and it selects more (`),
        lit(`${cellCounts}).${exprSentence(infoOf(ctx, refId))}`),
        prose(` ${action}`),
      ];
    },
  },
  'orphan-series': {
    audience: 'match-report',
    severity: 'warning',
    scope: 'panel',
    target: () => ({ cells: [] }),
    cause: (e) => [e.refId, e.labels, e.more],
    identityCause: (e) => e.refId,
    summary: (e, ctx) => {
      const total = e.labels.length + e.more;
      return `${counted(total, 'series', 'series')} of ${queryText(ctx, e.refId)} ${total === 1 ? 'belongs' : 'belong'} to no cell`;
    },
    details: (e) => [
      prose('No cell on the diagram matches these series. Ignore this if the diagram does not show those objects.'),
      ...e.labels.map((labels) => lit(`\n${formatLabels(labels)}`)),
      ...(e.more > 0 ? [lit(`\n+${e.more} more`)] : []),
    ],
  },
  'many-fields': {
    audience: 'problem',
    severity: 'warning',
    scope: 'panel',
    target: () => ({ cells: [] }),
    cause: (e) => [e.refId, e.message],
    summary: (e, ctx) => `${queryText(ctx, e.refId, true)} has extra number columns`,
    details: (e, ctx) => [
      lit(
        `The panel reads only the first number column of each result.${exprSentence(infoOf(ctx, e.refId))} Change the query to return one number column.`
      ),
    ],
  },
  'invalid-series': {
    audience: 'problem',
    severity: 'error',
    scope: 'panel',
    target: () => ({ cells: [] }),
    cause: (e) => [e.refId, e.message],
    summary: (e, ctx) => `Cannot read the data of ${queryText(ctx, e.refId)}`,
    details: (e, ctx) => [
      lit(
        `${ensurePeriod(e.message)}${exprSentence(infoOf(ctx, e.refId))} Change the query to the time series format.`
      ),
    ],
  },
  'duplicate-series': {
    audience: 'problem',
    severity: 'warning',
    scope: 'panel',
    target: () => ({ cells: [] }),
    cause: (e) => [e.refId, e.labels],
    summary: (e, ctx) => `${queryText(ctx, e.refId, true)} returns the same series two times`,
    details: (e, ctx) => [
      lit(
        `Two results have the same labels ${formatLabels(e.labels)} and different values at the same time.${exprSentence(infoOf(ctx, e.refId))} Keep a label in the query that makes the series different.`
      ),
    ],
  },
  'unit-mismatch': {
    audience: 'problem',
    severity: 'warning',
    scope: 'cell',
    target: (e) => ({ path: e.use, cells: e.cellIds }),
    cause: (e) => sorted(e.units),
    summary: (e, ctx) => {
      const n = e.cellIds.length;
      const label = ctx.useLabel || reportUse(e.use, e.cls, ctx.config);
      return `${counted(n, 'cell')} ${n === 1 ? 'shows' : 'show'} "Mixed units": class "${e.cls}", ${label}`;
    },
    details: (e, ctx) => [
      prose(`The series for ${pathsOf(ctx, e.use)} have the units `),
      lit(e.units.join(', ')),
      prose(
        '. The panel can combine only bit rates and byte rates. Set the same unit for these queries in the Grafana field options.'
      ),
    ],
  },
  'capacity-fallback': {
    audience: 'problem',
    severity: 'warning',
    scope: 'cell',
    target: (e) => ({ path: classPath(e.cls, 'capacity'), cells: e.cellIds }),
    cause: (e) => [e.reason, e.refId ?? null],
    summary: (e) => {
      const n = e.cellIds.length;
      return `${counted(n, 'link')} ${have(n)} no speed from the query: class "${e.cls}"`;
    },
    details: capacityReason,
  },
  'bad-cap': {
    audience: 'problem',
    severity: 'warning',
    scope: 'cell',
    target: (e) => ({ cells: e.cellIds }),
    cause: (e) => [e.attr, e.value],
    summary: (e) => `Link speed ${e.attr}="${e.value}" is not valid (${counted(e.cellIds.length, 'cell')})`,
    details: (e) => [
      prose('The panel cannot read '),
      code(`${e.attr}="${e.value}"`),
      prose(' as a speed. Write a number with `k`, `M`, `G`, or `T` (for example `1G` or `50M/10M`) in draw.io.'),
    ],
  },
  'cap-conflict': {
    audience: 'problem',
    severity: 'warning',
    scope: 'cell',
    target: (e) => ({ cells: e.cellIds }),
    cause: (e) => [e.cap, e.capacity],
    summary: (e) => {
      const n = e.cellIds.length;
      return `${counted(n, 'cell')} ${have(n)} two different link speeds`;
    },
    details: (e) => [
      prose('The attributes '),
      code(`cap="${e.cap}"`),
      prose(' and '),
      code(`capacity="${e.capacity}"`),
      prose(' are different. The panel uses `cap`. Remove the attribute `capacity` in draw.io.'),
    ],
  },
  'no-edge-ends': {
    audience: 'problem',
    severity: 'error',
    scope: 'cell',
    target: (e) => ({ cells: e.cellIds }),
    cause: (e) => e.reason,
    summary: (e) => {
      const n = e.cellIds.length;
      return `${counted(n, 'link')} cannot read ${n === 1 ? 'its' : 'their'} end devices`;
    },
    details: (e) =>
      e.reason === 'compressed page'
        ? text(
            'An old plugin version stored the diagram in a compressed form. Open the diagram in the draw.io editor and save it one time.'
          )
        : e.reason === 'the diagram XML does not parse'
          ? text('The stored diagram has damage. Import the `.drawio` file again.')
          : [lit(ensurePeriod(e.reason))],
  },
  'unused-field': {
    audience: 'problem',
    severity: 'warning',
    scope: 'cell',
    target: (e) => ({ path: classPath(e.cls, e.field), cells: e.cellIds }),
    cause: () => null,
    summary: (e) => `Link setting "${e.field}" has no effect on ${counted(e.cellIds.length, 'cell')}`,
    details: (e) =>
      text(
        `\`classes.${e.cls}.${e.field}\` applies only to links, and these cells are not links. Move \`${e.field}\` to a class that only links use.`
      ),
  },
};

/** The catalogue row of an entry. The one cast of the table: TypeScript does not narrow `CATALOGUE[entry.kind]`. */
export const specOf = (entry: ReportEntry) => CATALOGUE[entry.kind] as unknown as KindSpec<ReportKind>;

/** The YAML place and the cells of a report entry. */
export const entryTarget = (entry: ReportEntry): EntryTarget => specOf(entry).target(entry);

/** The text and the metadata of one report entry. */
export interface EntryDescription {
  summary: string;
  details: readonly ProblemDetailPart[];
  audience: Audience;
  severity: EntrySeverity;
  scope: ProblemScope;
}

/** The short line, the details and the metadata of a report entry (see `CATALOGUE`). */
export function describeEntry(entry: ReportEntry, ctx: DescribeContext = {}): EntryDescription {
  const spec = specOf(entry);
  const filled = { ...ctx, cls: ctx.cls ?? classOf(entry) };
  return {
    summary: spec.summary(entry, filled),
    details: spec.details(entry, filled).filter((part) => part.text.length > 0),
    audience: spec.audience,
    severity: spec.severity,
    scope: spec.scope,
  };
}
