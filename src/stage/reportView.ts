import type { ReportEntry } from '../binding/report';
import type { ConfigV4 } from '../model/v4';
import { parsePath, yamlPath } from '../model/yamlPath';

/** The YAML place of a report entry (a path or a line) and its cells (spec 4). */
export interface EntryTarget {
  path?: string;
  line?: number;
  cells: string[];
}

/**
 * A click in the report. A count row gives a path: the editor lights the cells of the path, as a cursor move does
 * (spec 5.3). An entry gives its own cells: the editor lights them; an entry with no cells moves the cursor only.
 */
export type ReportPick = { kind: 'path'; path: string } | ({ kind: 'entry' } & EntryTarget);

const classPath = (cls: string, ...rest: string[]) => yamlPath(['classes', cls, ...rest]);

/** The YAML place and the cells of a report entry. */
export function entryTarget(entry: ReportEntry): EntryTarget {
  switch (entry.kind) {
    case 'yaml':
      return { line: entry.line, cells: [] };
    case 'schema':
    case 'unknown-ref':
      return { path: entry.path, cells: [] };
    case 'outdated-config':
      return { path: 'version', cells: [] };
    case 'class-cycle':
    case 'class-unknown-parent':
    case 'class-invalid-parent':
      return { path: classPath(entry.cls, 'extends'), cells: [] };
    case 'class-no-cells':
      return { path: classPath(entry.cls), cells: [] };
    case 'class-no-match':
    case 'unmeasured-link':
    case 'end-ambiguous':
      return { path: classPath(entry.cls), cells: entry.cellIds };
    case 'unknown-override':
      return { path: yamlPath(['overrides', entry.cellId]), cells: [] };
    case 'missing-attr':
    case 'matcher-error':
    case 'template-unresolved':
      return { path: entry.path, cells: entry.cellIds };
    case 'no-series':
    case 'unit-mismatch':
      return { path: entry.use, cells: entry.cellIds };
    case 'many-series':
      return { path: entry.use, cells: entry.cells.map((c) => c.id) };
    case 'capacity-fallback':
      return { path: classPath(entry.cls, 'capacity'), cells: entry.cellIds };
    case 'unused-field':
      return { path: classPath(entry.cls, entry.field), cells: entry.cellIds };
    case 'unknown-class':
    case 'bad-cap':
    case 'cap-conflict':
    case 'no-edge-ends':
      return { cells: entry.cellIds };
    case 'query-unavailable':
    case 'orphan-series':
    case 'many-fields':
    case 'invalid-series':
    case 'duplicate-series':
      return { cells: [] };
  }
}

/** The class of a path: `classes.<c>…` gives `c`. */
export function classOfPath(path: string | undefined): string | undefined {
  if (!path) {
    return undefined;
  }
  const [root, name] = parsePath(path);
  return root === 'classes' && typeof name === 'string' ? name : undefined;
}

export interface ReportGroup {
  cls?: string;
  entries: ReportEntry[];
  uses: Array<{ label: string; target: EntryTarget }>;
}

/** Omit the displayed class on its own uses. Keep the source class on inherited uses and the full YAML target. */
export function reportUse(path: string, displayedClass: string | undefined, config?: ConfigV4 | null): string {
  const parts = parsePath(path);
  const [root, name, field, index] = parts;
  if (root !== 'classes' || typeof name !== 'string') {
    return path;
  }
  const short = yamlPath(parts.slice(name === displayedClass ? 2 : 1)) || name;
  const label = field === 'rows' && typeof index === 'number' ? config?.classes[name]?.rows?.[index]?.label : undefined;
  return label ? `${short} (${label})` : short;
}

/**
 * Group display rows only. The bind report and its YAML markers keep every entry.
 * Every key includes kind, class and the unordered cell set. The extra cause key is:
 *
 * | Kind | Extra cause key |
 * | unmeasured-link | unordered identity name set |
 * | end-ambiguous | none |
 * | missing-attr | attribute |
 * | unknown-ref | refId |
 * | matcher-error | matcher text and error message |
 * | no-series | refId |
 * | template-unresolved, unused-field, class-no-match, class-no-cells | none |
 * | many-series | refId and unordered cell id/count pairs |
 * | unit-mismatch | unordered unit set |
 * | capacity-fallback | reason and refId |
 * | no-edge-ends | reason |
 * | bad-cap | attribute name and value |
 * | cap-conflict | cap and capacity attribute values |
 * | class-cycle, class-unknown-parent, class-invalid-parent | none |
 * | unknown-class | bind name |
 * | unknown-override | cell id |
 * | schema | path and message |
 * | yaml | line and message |
 * | outdated-config | version |
 * | query-unavailable | refId, state and message |
 * | many-fields, invalid-series | refId and message |
 * | orphan-series | refId, label sets and overflow count |
 * | duplicate-series | refId and labels |
 *
 * Missing attributes, unknown refs, matcher errors and no-series rows come first, in that order.
 * Information about unmeasured links comes last. Other rows keep their source order.
 * Uses keep their source paths and source order.
 */
export function groupReport(entries: readonly ReportEntry[], config?: ConfigV4 | null): ReportGroup[] {
  const groups = new Map<string, ReportGroup>();
  for (const entry of entries) {
    const target = entryTarget(entry);
    const cls = 'cls' in entry ? entry.cls : classOfPath(target.path);
    const key = JSON.stringify([entry.kind, cls, [...new Set(target.cells)].sort(), causeOf(entry)]);
    let group = groups.get(key);
    if (!group) {
      group = { cls, entries: [], uses: [] };
      groups.set(key, group);
    }
    group.entries.push(entry);
    if (
      target.path &&
      target.path !== (cls && classPath(cls)) &&
      !group.uses.some((use) => use.target.path === target.path)
    ) {
      group.uses.push({ label: reportUse(target.path, cls, config), target });
    }
  }
  const priority = (group: ReportGroup) => {
    if (group.entries[0].kind === 'unmeasured-link') {
      return 5;
    }
    const at = ['missing-attr', 'unknown-ref', 'matcher-error', 'no-series'].indexOf(group.entries[0].kind);
    return at < 0 ? 4 : at;
  };
  return [...groups.values()].sort((a, b) => priority(a) - priority(b));
}

/**
 * The identity of a report entry across a refresh: its kind, its class, its YAML place (the use, the field, the path)
 * and the parts of its cause that a refresh does not change. Not its cells and not its counts.
 */
function entryIdentity(entry: ReportEntry, cls: string | undefined): string {
  const target = entryTarget(entry);
  const cause = entry.kind === 'many-series' ? null : entry.kind === 'orphan-series' ? entry.refId : causeOf(entry);
  return JSON.stringify([entry.kind, cls ?? null, target.path ?? null, cause]);
}

/**
 * The identity of a group across a refresh. `ids`: the identities of its entries. `key`: the first of them. The
 * groups split and merge when their cells change (the group equality has the cells), but each entry keeps its
 * identity: a merged group keeps the key of one of its parts, and a split keeps the key in the part with that entry.
 * A row that lost its key finds its group again by `ids`.
 */
export function groupIdentity(group: ReportGroup): { key: string; ids: string[] } {
  const ids = [...new Set(group.entries.map((entry) => entryIdentity(entry, group.cls)))].sort();
  return { key: ids[0], ids };
}

function causeOf(entry: ReportEntry): unknown {
  switch (entry.kind) {
    case 'unmeasured-link':
      return [...new Set(entry.attrs)].sort();
    case 'end-ambiguous':
      return null;
    case 'missing-attr':
      return entry.attr;
    case 'unknown-ref':
      return entry.refId;
    case 'matcher-error':
      return [entry.text, entry.message];
    case 'no-series':
      return entry.refId ?? null;
    case 'template-unresolved':
    case 'unused-field':
    case 'class-no-match':
    case 'class-no-cells':
    case 'class-cycle':
    case 'class-unknown-parent':
    case 'class-invalid-parent':
      return null;
    case 'many-series':
      return [
        entry.refId ?? null,
        entry.cells.map(({ id, count }) => [id, count] as const).sort(([a], [b]) => a.localeCompare(b)),
      ];
    case 'unit-mismatch':
      return [...new Set(entry.units)].sort();
    case 'capacity-fallback':
      return [entry.reason, entry.refId ?? null];
    case 'no-edge-ends':
      return entry.reason;
    case 'bad-cap':
      return [entry.attr, entry.value];
    case 'cap-conflict':
      return [entry.cap, entry.capacity];
    case 'unknown-class':
      return entry.bind;
    case 'unknown-override':
      return entry.cellId;
    case 'schema':
      return [entry.path, entry.message];
    case 'yaml':
      return [entry.line, entry.message];
    case 'outdated-config':
      return entry.version;
    case 'query-unavailable':
      return [entry.refId, entry.state, entry.message];
    case 'many-fields':
    case 'invalid-series':
      return [entry.refId, entry.message];
    case 'orphan-series':
      return [entry.refId, entry.labels, entry.more];
    case 'duplicate-series':
      return [entry.refId, entry.labels];
  }
}

export const counted = (n: number, singular: string, plural = `${singular}s`) => `${n} ${n === 1 ? singular : plural}`;
export const have = (n: number) => (n === 1 ? 'has' : 'have');
export const isAre = (n: number) => (n === 1 ? 'is' : 'are');

export interface ReportSummaryOptions {
  cls?: string;
  shortPath?: string;
  useLabel?: string;
  /** Formats a query ref in lower case (`query A` or `query A (VictoriaMetrics)`). */
  queryLabel?: (refId: string) => string;
  /** Formats a query ref in title case (`Query A` or `Query A (VictoriaMetrics)`). */
  queryTitle?: (refId: string) => string;
}

/**
 * The shared short line of a report entry for both the problem list and the Match report, aligned with `messages.md`.
 * Without datasource metadata (Match report), `{q}` falls back to `query {refId}`.
 */
export function reportEntrySummary(entry: ReportEntry, opts: ReportSummaryOptions = {}): string {
  const q = opts.queryLabel ?? ((refId: string) => `query ${refId}`);
  const Q = opts.queryTitle ?? ((refId: string) => `Query ${refId}`);
  const cls = opts.cls ?? ('cls' in entry ? entry.cls : undefined);
  switch (entry.kind) {
    case 'unmeasured-link': {
      const n = entry.cellIds.length;
      return `${counted(n, 'link')} ${have(n)} no measured end`;
    }
    case 'end-ambiguous': {
      const n = entry.cellIds.length;
      return `${counted(n, 'link')} ${n === 1 ? 'gets' : 'get'} no data from ${n === 1 ? 'its' : 'their'} source end`;
    }
    case 'schema': {
      const shortPath = opts.shortPath ?? reportUse(entry.path, cls);
      return cls ? `Class "${cls}": ${shortPath} is not valid` : `Config setting ${entry.path} is not valid`;
    }
    case 'yaml':
      return `The YAML is not valid (line ${entry.line})`;
    case 'outdated-config':
      return 'Old config version: the panel binds nothing';
    case 'query-unavailable':
      return `${entry.refId}: ${entry.message}`;
    case 'orphan-series': {
      const total = entry.labels.length + entry.more;
      return `${counted(total, 'series', 'series')} of ${q(entry.refId)} ${total === 1 ? 'belongs' : 'belong'} to no cell`;
    }
    case 'many-fields':
      return `${Q(entry.refId)} has extra number columns`;
    case 'invalid-series':
      return `Cannot read the data of ${q(entry.refId)}`;
    case 'duplicate-series':
      return `${Q(entry.refId)} returns the same series two times`;
    case 'unknown-ref':
      return `Class "${entry.cls}" uses unknown query ${entry.refId}`;
    case 'unknown-class': {
      const n = entry.cellIds.length;
      return `${counted(n, 'cell')} ${n === 1 ? 'uses' : 'use'} the unknown class "${entry.bind}"`;
    }
    case 'unknown-override':
      return `Override "${entry.cellId}": the diagram has no such cell`;
    case 'class-no-cells':
      return `No cell uses class "${entry.cls}"`;
    case 'class-no-match':
      return `Class "${entry.cls}" has no match rule (${counted(entry.cellIds.length, 'cell')})`;
    case 'class-cycle':
      return `Class "${entry.cls}" extends itself in a loop`;
    case 'class-unknown-parent':
      return `Class "${entry.cls}" extends an unknown class`;
    case 'class-invalid-parent':
      return `Class "${entry.cls}" extends a class that is not valid`;
    case 'missing-attr': {
      const n = entry.cellIds.length;
      return `${counted(n, 'cell')} ${have(n)} no attribute "${entry.attr}"`;
    }
    case 'matcher-error':
      return `Class "${entry.cls}": a regex is not valid (${counted(entry.cellIds.length, 'cell')})`;
    case 'template-unresolved':
      return `${counted(entry.cellIds.length, 'cell')}: a link or a text has no value to show`;
    case 'no-series': {
      const n = entry.cellIds.length;
      const label = opts.useLabel || reportUse(entry.use, entry.cls);
      return `${counted(n, 'cell')} ${n === 1 ? 'gets' : 'get'} no data: class "${entry.cls}", ${label}`;
    }
    case 'many-series': {
      const n = entry.cells.length;
      const label = opts.useLabel || reportUse(entry.use, entry.cls);
      return `${counted(n, 'cell')} ${n === 1 ? 'gets' : 'get'} several series: class "${entry.cls}", ${label}`;
    }
    case 'unit-mismatch': {
      const n = entry.cellIds.length;
      const label = opts.useLabel || reportUse(entry.use, entry.cls);
      return `${counted(n, 'cell')} ${n === 1 ? 'shows' : 'show'} "Mixed units": class "${entry.cls}", ${label}`;
    }
    case 'capacity-fallback': {
      const n = entry.cellIds.length;
      return `${counted(n, 'link')} ${have(n)} no speed from the query: class "${entry.cls}"`;
    }
    case 'bad-cap':
      return `Link speed ${entry.attr}="${entry.value}" is not valid (${counted(entry.cellIds.length, 'cell')})`;
    case 'cap-conflict': {
      const n = entry.cellIds.length;
      return `${counted(n, 'cell')} ${have(n)} two different link speeds`;
    }
    case 'no-edge-ends': {
      const n = entry.cellIds.length;
      return `${counted(n, 'link')} cannot read ${n === 1 ? 'its' : 'their'} end devices`;
    }
    case 'unused-field':
      return `Link setting "${entry.field}" has no effect on ${counted(entry.cellIds.length, 'cell')}`;
  }
}

/** The short cause text of a grouped Match report row. */
export function reportGroupLine(group: ReportGroup): string {
  const entry = group.entries[0];
  return reportEntrySummary(entry, {
    cls: group.cls,
    shortPath: group.uses[0]?.label,
    useLabel: group.uses.map((use) => use.label).join(', '),
  });
}

/** The short line of a single report entry. */
export function reportLine(entry: ReportEntry): string {
  return reportEntrySummary(entry);
}
