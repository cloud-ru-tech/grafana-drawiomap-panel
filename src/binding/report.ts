import type { Labels } from '@grafana/data';

export const REPORT_KINDS = [
  'schema',
  'yaml',
  'class-no-match',
  'class-cycle',
  'class-unknown-parent',
  'class-invalid-parent',
  'unknown-ref',
  'unknown-class',
  'unknown-override',
  'missing-attr',
  'matcher-error',
  'template-unresolved',
  'query-unavailable',
  'unmeasured-link',
  'end-ambiguous',
  'no-series',
  'many-series',
  'orphan-series',
  'many-fields',
  'invalid-series',
  'duplicate-series',
  'unit-mismatch',
  'capacity-fallback',
  'bad-cap',
  'cap-conflict',
  'no-edge-ends',
  'unused-field',
  'class-no-cells',
] as const;

export type UsePath = string;

export type ReportEntry =
  | { kind: 'schema'; path: string; message: string }
  | { kind: 'yaml'; line: number; message: string }
  | { kind: 'class-no-match'; cls: string; cellIds: string[] }
  | { kind: 'class-cycle' | 'class-unknown-parent' | 'class-invalid-parent'; cls: string }
  | { kind: 'unknown-ref'; cls: string; path: string; refId: string }
  | { kind: 'unknown-class'; cellIds: string[]; bind: string }
  | { kind: 'unknown-override'; cellId: string }
  | { kind: 'missing-attr'; cls: string; path: string; attr: string; cellIds: string[] }
  | { kind: 'matcher-error'; cls: string; path: string; text: string; message: string; cellIds: string[] }
  | { kind: 'template-unresolved'; cls: string; path: string; cellIds: string[] }
  | { kind: 'query-unavailable'; refId: string; state: 'error' | 'loading'; message: string }
  | { kind: 'unmeasured-link'; cls: string; attrs: string[]; cellIds: string[] }
  | { kind: 'end-ambiguous'; cls: string; cellIds: string[] }
  | { kind: 'no-series'; cls: string; use: UsePath; refId?: string; cellIds: string[] }
  | { kind: 'many-series'; cls: string; use: UsePath; refId?: string; cells: Array<{ id: string; count: number }> }
  | { kind: 'orphan-series'; refId: string; labels: Labels[]; more: number }
  | { kind: 'many-fields' | 'invalid-series'; refId: string; message: string }
  | { kind: 'duplicate-series'; refId: string; labels: Labels }
  | { kind: 'unit-mismatch'; cls: string; use: UsePath; units: string[]; cellIds: string[] }
  | { kind: 'capacity-fallback'; cls: string; reason: string; refId?: string; cellIds: string[] }
  | { kind: 'bad-cap'; attr: 'cap' | 'capacity'; value: string; cellIds: string[] }
  | { kind: 'cap-conflict'; cap: string; capacity: string; cellIds: string[] }
  | { kind: 'no-edge-ends'; reason: string; cellIds: string[] }
  | { kind: 'unused-field'; cls: string; field: string; cellIds: string[] }
  | { kind: 'class-no-cells'; cls: string };

/** A report entry that lists the cells it applies to. */
export type CellsEntry = Extract<ReportEntry, { cellIds: string[] }>;
/** The same entry without its cells: the key that the collector merges the cells under. */
export type CellsFree = CellsEntry extends infer E ? (E extends CellsEntry ? Omit<E, 'cellIds'> : never) : never;

/**
 * The report of one bind: each entry once, in the order of its first sight, the cells of an entry merged in the
 * order of the cells. The order of the entries is part of the interface: the match report shows them in this order.
 */
export class Report {
  readonly entries: ReportEntry[];
  private readonly byKey = new Map<string, ReportEntry>();
  /** the cells of each entry that has cells: the check for a repeat is O(1) */
  private readonly cellsOf = new Map<ReportEntry, Set<string>>();

  /** `first` holds the entries of the validation: they stay first and they are not merged. */
  constructor(first: readonly ReportEntry[] = []) {
    this.entries = [...first];
  }

  /** Adds an entry that has no cells, unless the same entry is in the report already. */
  once(entry: ReportEntry): void {
    const key = JSON.stringify(entry);
    if (!this.byKey.has(key)) {
      this.byKey.set(key, entry);
      this.entries.push(entry);
    }
  }

  /** Adds the cell to the entry with the same fields; a cell is in an entry once. */
  cell(entry: CellsFree, cellId: string): void {
    const key = JSON.stringify(entry);
    let found = this.byKey.get(key) as CellsEntry | undefined;
    if (!found) {
      found = { ...entry, cellIds: [] } as CellsEntry;
      this.byKey.set(key, found);
      this.entries.push(found);
      this.cellsOf.set(found, new Set());
    }
    const seen = this.cellsOf.get(found)!;
    if (!seen.has(cellId)) {
      seen.add(cellId);
      found.cellIds.push(cellId);
    }
  }

  /** Adds the cells of an entry that another module made (the capacity), one by one. */
  cells(entry: CellsEntry): void {
    const { cellIds, ...rest } = entry;
    cellIds.forEach((id) => this.cell(rest as CellsFree, id));
  }

  /** Adds the count of one cell to the `many-series` entry of the class and the use. */
  manySeries(cls: string, use: UsePath, id: string, count: number, refId?: string): void {
    const key = JSON.stringify(['many-series', cls, use]);
    let found = this.byKey.get(key) as Extract<ReportEntry, { kind: 'many-series' }> | undefined;
    if (!found) {
      found = { kind: 'many-series', cls, use, ...(refId ? { refId } : {}), cells: [] };
      this.byKey.set(key, found);
      this.entries.push(found);
    }
    found.cells.push({ id, count });
  }
}
