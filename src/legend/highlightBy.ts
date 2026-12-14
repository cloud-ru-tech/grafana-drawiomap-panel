import type { EndContext } from '../binding/edgeEnds';
import { canonicalAttrName, isReservedAttr, META_KEY } from '../config/attrName';
import type { CellEntry, CellIndex } from '../types';

/**
 * One highlight entry of the **Highlight by** option: an attribute name (`role`) or a scoped path (`site/room/rack`).
 * The last name of the path is the attribute; the names before it are the parent attributes that make a value unique.
 */
export interface HighlightEntry {
  /** The canonical text: the names trimmed, in lower case, joined with `/`. The option saves this text. */
  text: string;
  path: string[];
}

/** One highlight value: a value of an entry in the diagram, with the cells that carry it. */
export interface HighlightValue {
  /** The identity of the value in its entry: its parent values (null when the cell lacks one) and its own value. */
  key: string;
  /** The value, and its parent values when the value repeats in its entry: `rack-14 · site-01 / room-02`. */
  label: string;
  /** The cells that carry the value, in the order of the cell index. */
  cells: string[];
}

/** The values of one entry, sorted by value. */
export interface HighlightGroup {
  entry: string;
  values: HighlightValue[];
}

/** The highlight selection of a panel: the entry and the key of the value. */
export interface HighlightSelection {
  entry: string;
  key: string;
}

/** The text of a missing parent in a label: `(no room)`. */
const noValue = (name: string) => `(no ${name})`;

/** The names of an entry, trimmed, in lower case (the HTML parser writes `data-meta-*` names in lower case). */
const namesOf = (raw: string) => raw.split('/').map((name) => canonicalAttrName(name.trim()));

/** The canonical text of an entry. An invalid entry gives its normalised text too. */
export const canonicalEntry = (raw: string) => namesOf(raw).join('/');

/** The entries of a saved option: a value that is not an array of strings reads as no entries. */
export function highlightEntries(saved: unknown): readonly string[] {
  return Array.isArray(saved) && saved.every((e) => typeof e === 'string') ? saved : NO_ENTRIES;
}
const NO_ENTRIES: readonly string[] = [];

/**
 * Reads one entry of the option; null for an entry that is not valid: an empty name, a name that is not a cell
 * attribute name, or a reserved name. The option editor tells why (`attrNameProblem`); view mode needs only the answer.
 */
export function parseHighlightEntry(raw: string): HighlightEntry | null {
  const path = namesOf(raw);
  const valid = path.every((name) => META_KEY.test(name) && name !== '__proto__' && !isReservedAttr(name));
  return valid ? { text: path.join('/'), path } : null;
}

/**
 * A canvas cell: the root cell `0`, the portograph canvas and layers, and a cell that draws nothing directly below
 * the root or at the top of the svg (a draw.io layer). Such a cell gives no highlight value. A plain draw.io group
 * (`style=group`) also draws nothing, but it is below a layer: it is a container and gives a value.
 * @param id    the cell id
 * @param above the id of the nearest cell that holds the cell, or undefined
 * @param draws whether the cell has a shape, a line or a label of its own; called only when the id and the place do
 *              not decide
 */
export function isCanvasCell(id: string, above: string | undefined, draws: () => boolean): boolean {
  if (id === '0' || id === 'pg-canvas' || id.startsWith('pg-layer~')) {
    return true;
  }
  return (above === undefined || above === '0') && !draws();
}

const canvas = (cell: CellEntry) =>
  isCanvasCell(
    cell.meta.id,
    cell.group.parentElement?.closest('[data-cell-id]')?.getAttribute('data-cell-id') ?? undefined,
    () => !!(cell.shape || cell.line || cell.label)
  );

const byValue = new Intl.Collator(undefined, { numeric: true });

/**
 * The highlight groups of a cell index: for each valid entry, in the order of the entries, the values that the cells
 * carry. A cell carries a value only in its own attributes, and an empty value is no value. The canvas cells (the
 * root and the layers) carry none. An invalid entry, a repeated entry and an entry with no values give no group.
 */
export function buildHighlightGroups(index: CellIndex, entries: readonly string[]): HighlightGroup[] {
  const groups: HighlightGroup[] = [];
  const seen = new Set<string>();
  for (const raw of entries) {
    const entry = parseHighlightEntry(raw);
    if (!entry || seen.has(entry.text)) {
      continue;
    }
    seen.add(entry.text);
    const name = entry.path[entry.path.length - 1];
    const parents = entry.path.slice(0, -1);
    const found = new Map<string, { value: string; scope: Array<string | null>; cells: string[] }>();
    for (const cell of index.values()) {
      const attrs = cell.meta.attrs;
      const value = Object.hasOwn(attrs, name) ? attrs[name] : '';
      if (!value || canvas(cell)) {
        continue;
      }
      const scope = parents.map((p) => (Object.hasOwn(attrs, p) && attrs[p] ? attrs[p] : null));
      const key = JSON.stringify([...scope, value]);
      const hit = found.get(key);
      if (hit) {
        hit.cells.push(cell.meta.id);
      } else {
        found.set(key, { value, scope, cells: [cell.meta.id] });
      }
    }
    if (found.size === 0) {
      continue;
    }
    const count = new Map<string, number>();
    for (const { value } of found.values()) {
      count.set(value, (count.get(value) ?? 0) + 1);
    }
    const values = Array.from(found, ([key, { value, scope, cells }]) => ({
      key,
      label: count.get(value)! > 1 ? `${value} · ${scope.map((s, i) => s ?? noValue(parents[i])).join(' / ')}` : value,
      cells,
      value,
    }))
      .sort((a, b) => byValue.compare(a.value, b.value) || byValue.compare(a.label, b.label))
      .map(({ key, label, cells }) => ({ key, label, cells }));
    groups.push({ entry: entry.text, values });
  }
  return groups;
}

/** The value of a selection in the groups, or undefined when the diagram or the option does not have it now. */
export function findHighlightValue(
  groups: readonly HighlightGroup[],
  selection: HighlightSelection
): HighlightValue | undefined {
  return groups.find((g) => g.entry === selection.entry)?.values.find((v) => v.key === selection.key);
}

/**
 * The cells that a highlight value keeps bright: the cells that carry it; each cell whose chain of parents reaches
 * one of them (the ports of a node; the cells inside a container); each link with an end in one of them. The node at
 * the other end of a link is not in the set; the label cells of a link (its children in the XML) are. The parts of the
 * cells (icon, description, a portograph link label) come from `highlightCells`.
 */
export function highlightLit(value: HighlightValue, ends: Pick<EndContext, 'ends' | 'parents'>): string[] {
  const carries = new Set(value.cells);
  const reaches = new Map<string, boolean>();
  const inside = (start: string | undefined): boolean => {
    const path: string[] = [];
    let result = false;
    for (let id = start; id !== undefined; id = ends.parents.get(id)) {
      const known = reaches.get(id);
      if (known !== undefined) {
        result = known;
        break;
      }
      if (carries.has(id)) {
        result = true;
        break;
      }
      // a loop of parents ends the search
      if (path.includes(id)) {
        break;
      }
      path.push(id);
    }
    for (const id of path) {
      reaches.set(id, result);
    }
    return result;
  };
  const lit = new Set(value.cells);
  for (const id of ends.parents.keys()) {
    if (inside(id)) {
      lit.add(id);
    }
  }
  const links = new Set<string>();
  for (const [id, { source, target }] of ends.ends) {
    if (inside(source) || inside(target)) {
      links.add(id);
      lit.add(id);
    }
  }
  // The label of an edge in a plain draw.io diagram is a cell of its own, a child of the edge in the XML: it has no
  // owner (`ownerId`), so the parts of `highlightCells` do not reach it. Only the direct children of a lit link.
  for (const [id, parent] of ends.parents) {
    if (links.has(parent)) {
      lit.add(id);
    }
  }
  return [...lit];
}
