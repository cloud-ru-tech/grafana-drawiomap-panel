import type { ReportEntry } from '../binding/report';
import type { BindingConfig } from '../model/v4';
import {
  CATALOGUE,
  classOfPath,
  classPath,
  describeEntry,
  entryTarget,
  reportUse,
  specOf,
  type DescribeContext,
  type EntryDescription,
  type EntryTarget,
} from './catalogue';
import { cellsOfRefIds, type CellUses } from './problemCells';

/**
 * A click in the report. A count row gives a path: the editor lights the cells of the path, as a cursor move does
 * (spec 5.3). An entry gives its own cells: the editor lights them; an entry with no cells moves the cursor only.
 */
export type ReportPick = { kind: 'path'; path: string } | ({ kind: 'entry' } & EntryTarget);

export interface ReportGroup {
  cls?: string;
  entries: ReportEntry[];
  uses: Array<{ label: string; target: EntryTarget }>;
}

/**
 * Group display rows only. The bind report and its YAML markers keep every entry. Every key includes kind, class, the
 * unordered cell set and the cause of the kind (`KindSpec.cause` in `CATALOGUE`).
 *
 * The rows are in the order of `KindSpec.sortPriority`: missing attributes, unknown refs, matcher errors and no-series
 * rows come first, in that order. Information about unmeasured links comes last. Other rows keep their source order.
 * Uses keep their source paths and source order.
 */
export function groupReport(entries: readonly ReportEntry[], config?: BindingConfig | null): ReportGroup[] {
  const groups = new Map<string, ReportGroup>();
  for (const entry of entries) {
    const spec = specOf(entry);
    const target = spec.target(entry);
    const cls = 'cls' in entry ? entry.cls : classOfPath(target.path);
    const key = JSON.stringify([entry.kind, cls, [...new Set(target.cells)].sort(), spec.cause(entry)]);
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
  const priority = (group: ReportGroup) => CATALOGUE[group.entries[0].kind].sortPriority ?? 4;
  return [...groups.values()].sort((a, b) => priority(a) - priority(b));
}

/**
 * The identity of a report entry across a refresh: its kind, its class, its YAML place (the use, the field, the path)
 * and the parts of its cause that a refresh does not change. Not its cells and not its counts.
 */
function entryIdentity(entry: ReportEntry, cls: string | undefined): string {
  const spec = specOf(entry);
  const cause = spec.identityCause ? spec.identityCause(entry) : spec.cause(entry);
  return JSON.stringify([entry.kind, cls ?? null, spec.target(entry).path ?? null, cause]);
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

/**
 * The text of a group: the text of its first entry, with the class, the uses and the paths of the whole group. The
 * problem list adds the bound cells and the datasource names (`extra`); the Match report has neither.
 */
export function describeGroup(
  group: ReportGroup,
  extra: Pick<DescribeContext, 'config' | 'cells' | 'queryInfo'> = {}
): EntryDescription {
  return describeEntry(group.entries[0], {
    ...extra,
    cls: group.cls,
    shortPath: group.uses[0]?.label,
    useLabel: group.uses.map((use) => use.label).join(', ') || undefined,
    paths: group.uses.length > 1 ? group.uses.map((use) => `\`${use.target.path}\``).join(', ') : undefined,
  });
}

/**
 * The cells of a group of report entries: the cells of each entry, and for an unknown query (`unknown-ref`, which
 * has no cells of its own) the cells that bind that refId.
 */
export function groupCells(group: ReportGroup, cells: CellUses): string[] {
  const refIds = new Set<string>();
  const out = new Set<string>();
  for (const entry of group.entries) {
    if (entry.kind === 'unknown-ref') {
      refIds.add(entry.refId);
    }
    for (const id of entryTarget(entry).cells) {
      out.add(id);
    }
  }
  if (refIds.size) {
    for (const id of cellsOfRefIds(cells, refIds)) {
      out.add(id);
    }
  }
  return [...out];
}
