import type { CellIndex } from '../types';

export const LEGEND_ACTIVE = 'dmap-legend-active';
export const LEGEND_MEMBER = 'dmap-legend-member';
export const LEGEND_HIT = 'dmap-legend-hit';

/**
 * The CSS of the highlight, for the rule of the stage element (`&`: the element that holds the root svg). A legend
 * entry under the pointer: the other cells of the legend dim. The same marks show a problem row, a legend row of the
 * diagram and the highlight selection (`litCells`).
 */
export const LEGEND_STAGE_CSS = [
  `& .${LEGEND_MEMBER} { transition: opacity 120ms; }`,
  // Only a cell group dims: the copies of the Hover focus (linkFocus) drop data-cell-id and keep the class, and must
  // show in full above the scrim.
  `& svg.${LEGEND_ACTIVE} .${LEGEND_MEMBER}[data-cell-id]:not(.${LEGEND_HIT}):not(:has(.${LEGEND_HIT})) { opacity: 0.2; }`,
].join('\n');

/** The cells and their parts (icon, description, link label). */
function withParts(ids: string[], cells: CellIndex): Set<string> {
  const out = new Set(ids);
  for (const [id, entry] of cells) {
    if (entry.ownerId && out.has(entry.ownerId)) {
      out.add(id);
    }
  }
  return out;
}

/**
 * Shows the cells of a legend entry: the root gets LEGEND_ACTIVE, the cells of the legend LEGEND_MEMBER and the
 * cells of the entry LEGEND_HIT. The stage CSS (`LEGEND_STAGE_CSS`) dims the members that are not hits. `hits` null
 * clears all marks.
 */
export function highlightCells(root: Element, cells: CellIndex, members: string[], hits: string[] | null): void {
  root.classList.remove(LEGEND_ACTIVE);
  root
    .querySelectorAll(`.${LEGEND_MEMBER}, .${LEGEND_HIT}`)
    .forEach((el) => el.classList.remove(LEGEND_MEMBER, LEGEND_HIT));
  if (!hits) {
    return;
  }
  root.classList.add(LEGEND_ACTIVE);
  for (const id of withParts(members, cells)) {
    cells.get(id)?.group.classList.add(LEGEND_MEMBER);
  }
  for (const id of withParts(hits, cells)) {
    cells.get(id)?.group.classList.add(LEGEND_HIT);
  }
}
