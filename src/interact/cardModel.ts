import type { Field, LinkModel } from '@grafana/data';
import type { CellPatch, RowSlot } from '../types';
import { defaultUrlTitle } from '../config/links';
import type { BindResult, BoundCell, BoundUse } from '../binding/bind';
import type { CardContext } from '../binding/context';
import { diagramTitle } from '../binding/diagramTitle';
import { statusShortText } from '../binding/statusText';
import { isAllowedUrl, opensApp } from '../config/url';
import { queryRow } from '../rows/rowModel';
import type { CardRow } from '../rows/types';

/**
 * True when the card of the cell has rows or links: a URL, a row of its class, a status, or a series with data links
 * in its field config. It reads no series values, so the panel can call it for all cells once per data update.
 */
export function opensCard(patch: CellPatch, uses: readonly BoundUse[] = []): boolean {
  if (patch.urls.length > 0 || (patch.rows?.length ?? 0) > 0 || patch.status !== undefined) {
    return true;
  }
  // a cheap guess: getLinks can still drop a link, then the card has nothing to show and does not open
  return uses.some(({ series }) => !!series[0]?.field.getLinks && (series[0].field.config.links?.length ?? 0) > 0);
}

/**
 * The Grafana data links of a cell: the field config links of the first series of each use, in the order of the
 * uses. The context is the row of the last value in the frame of the field: Grafana formats `${__value.text}` from
 * that row. A link whose target is already in `links` is not added again. A link whose URL `isAllowedUrl` refuses is
 * not added: Grafana fills the link templates from series values, the same input as the card row URLs.
 */
function fieldLinks(cell: BoundCell, links: LinkModel[]): void {
  const seen = new Set<Field>();
  for (const { series } of cell.uses) {
    const field = series[0]?.field;
    if (!field?.getLinks || seen.has(field)) {
      continue;
    }
    seen.add(field);
    const values = field.values as ReadonlyArray<number | null | undefined>;
    let row = values.length - 1;
    while (row > 0 && typeof values[row] !== 'number') {
      row--;
    }
    for (const link of field.getLinks({ valueRowIndex: Math.max(0, row) })) {
      if (isAllowedUrl(link.href) && !links.some((l) => l.href === link.href)) {
        links.push(link);
      }
    }
  }
}

export interface CardModel {
  title: string;
  rows: CardRow[];
  links: LinkModel[];
}

export type { CardContext };

/** A new tab by default; the current tab with `newTab: false`, and for a link that an app of the system opens (ssh). */
const tabOf = (newTab: boolean | undefined, href: string): '_blank' | undefined =>
  newTab === false || opensApp(href) ? undefined : '_blank';

/**
 * The row with the link of its slot (`url`), in the tab rules of the footer links. The row is new: it takes the link
 * in place, with no object spread (a spread adds the SWC helpers to this view-mode module).
 */
function withLink(row: CardRow, slot: RowSlot): CardRow {
  if (slot.url) {
    row.href = slot.url;
    row.target = tabOf(slot.newTab, slot.url);
  }
  return row;
}

/**
 * The card of a cell (spec 3.7, 3.5 step 6, 3.6): a status row when the status is not normal, then the rows of the
 * effective class in their order. A `history` row draws up to MAX_LINES lines in one `yDomain` range, a `value` row
 * reduces across its series, an `updown` row reduces each direction at each timestamp. The URL of the cell, the data
 * links of its series and the `drilldown` rows are the footer links, in this order; the `url` of another row is the
 * link of that row (`href`). A row is stale when one of its series is stale; on a relative range the row gives the
 * deadline (`staleAfter`) and the card reads the clock.
 */
export function buildCard(cellId: string, bound: Pick<BindResult, 'cells'>, ctx: CardContext): CardModel {
  const meta = ctx.index.get(cellId)?.meta;
  const title = meta ? diagramTitle(meta, ctx.index, ctx.xml) : cellId;
  const card: CardModel = { title, rows: [], links: [] };
  const cell = bound.cells.get(cellId);
  const patch = cell?.patch;
  if (!cell || !patch) {
    return card;
  }
  for (const u of patch.urls) {
    card.links.push({
      title: u.title ?? defaultUrlTitle(u.url, title),
      href: u.url,
      target: tabOf(u.newTab, u.url),
      origin: patch,
    });
  }
  fieldLinks(cell, card.links);
  const slots = patch.rows ?? [];
  const status = patch.status;
  // a state that is not normal and its reason come first; a normal status shows only on a card with no rows
  if (status && (status.state !== 'normal' || !slots.length)) {
    card.rows.push({
      key: 'status',
      kind: 'status',
      status: status.state,
      title: status.state,
      text: statusShortText(status, !!ctx.editing, status.text),
      state: 'ready',
      stale: false,
    });
  }
  slots.forEach((slot, i) => {
    const key = `row-${i}`;
    if (slot.kind === 'metadata') {
      card.rows.push(
        withLink(
          { key, kind: slot.kind, title: slot.label ?? '', text: slot.text ?? '', state: 'ready', stale: false },
          slot
        )
      );
      return;
    }
    if (slot.kind === 'drilldown') {
      // a drilldown is a footer link, not a row
      const href = slot.url ?? '';
      if (href && !card.links.some((l) => l.href === href)) {
        card.links.push({
          title: slot.label ?? defaultUrlTitle(href, title),
          href,
          target: tabOf(slot.newTab, href),
          origin: patch,
        });
      }
      return;
    }
    const row = queryRow(key, slot.kind, slot.path, cell, ctx);
    if (row) {
      card.rows.push(withLink(row, slot));
    }
  });
  return card;
}
