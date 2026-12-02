import { useEffect, useRef, useState } from 'react';
import type { HighlightStore, WarningOwner } from '../legend/highlightStore';

/**
 * A row that can light cells on the map: a stable key (it does not change with the count of cells, so a refresh keeps
 * the row, its focus and its light) and its cells now.
 */
export interface LitRow {
  key: string;
  /**
   * The keys that this row also answers to: a row of a report group that merged with another group has the key of
   * one part and the identities of both. A claimed row whose key went moves to the row that has the key here.
   */
  ids?: readonly string[];
  cells: readonly string[];
}

/** The handlers that a row spreads on its element. */
export interface RowHandlers {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onFocus: () => void;
  onBlur: () => void;
}

/** The warning light of one list (the warning list or the status band): see `HighlightStore.claimWarning`. */
export interface RowLight {
  claim(cells: readonly string[]): number;
  update(token: number, cells: readonly string[]): void;
  release(token: number): void;
  /** True while a row of this list has the light and lights cells. */
  lit(): boolean;
  subscribe(listener: () => void): () => void;
}

/** The warning light of the rows of `owner`. */
export function rowLight(store: HighlightStore, owner: WarningOwner): RowLight {
  return {
    claim: (cells) => store.claimWarning(owner, cells),
    update: (token, cells) => store.updateWarning(token, cells),
    release: (token) => store.releaseWarning(token),
    lit: () => {
      const warning = store.get().warning;
      return warning?.owner === owner && warning.cells.length > 0;
    },
    subscribe: (listener) => store.subscribe(listener),
  };
}

// cell ids are draw.io ids: they have no NUL character
const SEP = '\u0000';

/**
 * The rows of one list light their cells with `light`. A pointer enter or a focus on a row claims the light, also
 * from a row of the other list: the last claim wins. A leave or a blur releases only the claim of its own row. The
 * cells come from the current rows, so a refresh that changes the cells of the claimed row lights the new cells, but
 * only while that claim is the last one. A row that goes (a refresh, a new diagram, the list or the band closes)
 * releases its claim: React sends no leave or blur for a removed element. A row with no cells claims the light and
 * lights nothing.
 */
export function useRowHighlight(rows: readonly LitRow[], light?: RowLight): (key: string) => RowHandlers {
  // the row of this list that holds a claim, and the token of that claim
  const held = useRef<{ key: string; token: number } | null>(null);
  // the same key, for the render: the cells of the claimed row now
  const [active, setActive] = useState<string | null>(null);
  const row =
    active === null ? undefined : (rows.find((r) => r.key === active) ?? rows.find((r) => r.ids?.includes(active)));
  // a row that went: forget it, so that a new row with the same key does not light with no pointer or focus on it;
  // a row that has a new key (its group merged): follow it
  if (active !== null && row?.key !== active) {
    setActive(row ? row.key : null);
  }
  // one string for the cells: the effect runs only when the cells change, not on each render
  const cells = row ? row.cells.join(SEP) : '';
  const rowKey = row?.key;
  useEffect(() => {
    const claim = held.current;
    if (!claim || !light) {
      return;
    }
    if (rowKey !== undefined) {
      held.current = { ...claim, key: rowKey };
      light.update(claim.token, cells ? cells.split(SEP) : []);
    } else {
      light.release(claim.token);
      held.current = null;
    }
  }, [cells, rowKey, light]);
  // the list or the band goes: release its claim
  useEffect(() => {
    const claim = held;
    return () => {
      if (claim.current) {
        light?.release(claim.current.token);
        claim.current = null;
      }
    };
  }, [light]);
  const take = (key: string) => {
    if (!light) {
      return;
    }
    held.current = { key, token: light.claim(rows.find((r) => r.key === key)?.cells ?? []) };
    setActive(key);
  };
  const drop = (key: string) => {
    if (held.current?.key !== key) {
      return;
    }
    light?.release(held.current.token);
    held.current = null;
    setActive(null);
  };
  return (key) => ({
    onPointerEnter: () => take(key),
    onPointerLeave: () => drop(key),
    onFocus: () => take(key),
    onBlur: () => drop(key),
  });
}
