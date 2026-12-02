import React from 'react';
import { createTheme } from '@grafana/data';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CornerControls, LIST_FADED } from './CornerControls';
import { createHighlightStore } from '../legend/highlightStore';
import { rowLight } from './rowHighlight';
import { StatusBand, bandLayout, type BandRowV4 } from './StatusBand';
import { WarningList } from './WarningList';
import { groupCells, panelWarning, type WarningItem } from '../stage/warningCells';
import { groupIdentity, groupReport } from '../stage/reportView';
import type { ReportEntry } from '../binding/report';

vi.mock('@grafana/ui', () => ({
  useTheme2: () => createTheme(),
  useStyles2: (fn: (theme: ReturnType<typeof createTheme>) => unknown) => fn(createTheme()),
  Button: ({ children }: { children?: React.ReactNode }) => <button>{children}</button>,
  IconButton: (props: { 'aria-label'?: string; 'data-testid'?: string; onClick?: () => void }) => (
    <button aria-label={props['aria-label']} data-testid={props['data-testid']} onClick={props.onClick} />
  ),
}));

const WARNINGS = ['Override for cell "x" matches no cell', 'Unit "foo" is unknown'];

const corner = (warnings: string[]) => (
  <CornerControls
    bandHeight={0}
    zoomed={false}
    editing={false}
    width={600}
    warnings={warnings.map((w) => panelWarning(w))}
    onReset={() => {}}
    onEditBindings={() => {}}
    onRowHeight={() => {}}
  />
);

function setup(warnings = WARNINGS) {
  const view = render(corner(warnings));
  return Object.assign(screen.getByTestId('dmap-warning-badge'), { rerender: view.rerender });
}
const tip = () => screen.queryByTestId('dmap-warning-tooltip');
const list = () => screen.queryByTestId('dmap-warning-list');
const FAILED =
  'VM is not reachable (host not found): 2 queries fail\n• up: up\n• broken (not used): rate(x[5m]\nError: no such host';

describe('the warning badge tooltip', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('has no native title and can take the focus', () => {
    const badge = setup();
    expect(badge.hasAttribute('title')).toBe(false);
    expect(badge.tabIndex).toBe(0);
  });

  it('opens on pointerenter with no timer, closes on pointerleave', () => {
    vi.useFakeTimers();
    const badge = setup();
    fireEvent.pointerEnter(badge, { pointerType: 'mouse' });
    expect(tip()).not.toBeNull();
    expect(badge.getAttribute('aria-describedby')).toBe(tip()!.id);
    fireEvent.pointerLeave(badge, { pointerType: 'mouse' });
    expect(tip()).toBeNull();
    expect(badge.hasAttribute('aria-describedby')).toBe(false);
  });

  it('shows every warning on its own line', () => {
    const badge = setup();
    fireEvent.pointerEnter(badge, { pointerType: 'mouse' });
    const lines = Array.from(tip()!.children).map((line) => line.textContent);
    expect(lines).toEqual(WARNINGS);
  });

  it('opens on the keyboard focus', () => {
    const badge = setup();
    act(() => badge.focus());
    expect(tip()).not.toBeNull();
    act(() => badge.blur());
    expect(tip()).toBeNull();
  });

  it('a tap opens the pinned list and no tooltip; a second tap closes it', () => {
    const badge = setup();
    fireEvent.pointerDown(badge, { pointerType: 'touch' });
    act(() => badge.focus());
    expect(tip()).toBeNull();
    fireEvent.click(badge);
    expect(tip()).toBeNull();
    expect(list()).not.toBeNull();
    expect(badge.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(badge);
    expect(list()).toBeNull();
  });

  it('Esc closes the tooltip', () => {
    const badge = setup();
    fireEvent.pointerEnter(badge, { pointerType: 'mouse' });
    expect(tip()).not.toBeNull();
    fireEvent.keyDown(badge, { key: 'Escape' });
    expect(tip()).toBeNull();
  });

  it('does not come back with the next warnings after the badge went away under the pointer', () => {
    const badge = setup();
    fireEvent.pointerEnter(badge, { pointerType: 'mouse' });
    expect(tip()).not.toBeNull();
    // a refresh with no warnings removes the badge: React sends no pointerleave
    badge.rerender(corner([]));
    expect(tip()).toBeNull();
    badge.rerender(corner(WARNINGS));
    expect(tip()).toBeNull();
  });

  it('the tooltip shows the short line of each warning and a hint when a warning has details', () => {
    const badge = setup([FAILED, 'up: 2 series select no cell']);
    fireEvent.pointerEnter(badge, { pointerType: 'mouse' });
    expect(tip()!.textContent).toBe(
      'VM is not reachable (host not found): 2 queries failup: 2 series select no cellClick or press Enter for details'
    );
  });

  it('a click pins the list; a line opens its details; Esc, ✕ and a pointer down outside close it', () => {
    const badge = setup([FAILED, 'up: 2 series select no cell']);
    fireEvent.pointerEnter(badge, { pointerType: 'mouse' });
    fireEvent.click(badge);
    // the pinned list takes the place of the tooltip, and it has the focus
    expect(tip()).toBeNull();
    const dialog = list()!.querySelector('[role="dialog"]');
    expect(document.activeElement).toBe(dialog);
    const items = screen.getAllByTestId('dmap-warning-item');
    expect(items).toHaveLength(2);
    // a warning without details is plain text; one with details is a closed disclosure
    expect(items[1].querySelector('button')).toBeNull();
    const toggle = items[0].querySelector('button')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('dmap-warning-details')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('dmap-warning-details').textContent).toBe(
      '• up: up\n• broken (not used): rate(x[5m]\nError: no such host'
    );
    // a pointer move onto the badge while the list is pinned shows no tooltip
    fireEvent.pointerEnter(badge, { pointerType: 'mouse' });
    expect(tip()).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(badge);

    fireEvent.keyDown(badge, { key: 'Enter' });
    expect(list()).not.toBeNull();
    fireEvent.click(screen.getByTestId('dmap-warning-close'));
    expect(list()).toBeNull();

    fireEvent.click(badge);
    fireEvent.pointerDown(document.body);
    expect(list()).toBeNull();
  });
});

describe('the warning list highlight', () => {
  const item = (key: string, text: string, cells: string[]): WarningItem => ({ key, text, cells });
  const setup = () => {
    const store = createHighlightStore();
    return { store, list: rowLight(store, 'list'), band: rowLight(store, 'band') };
  };
  const listOf = (warnings: WarningItem[], light: ReturnType<typeof rowLight>) => (
    <WarningList warnings={warnings} onClose={() => {}} light={light} />
  );
  const rows = () => screen.getAllByTestId('dmap-warning-item');
  /** A pointer move from one element to another one: React sends leave and enter only up to the shared parent. */
  const move = (from: Element, to: Element) => fireEvent.pointerOut(from, { relatedTarget: to });

  it('a move from a row into the gap between rows (the list) clears the light', () => {
    const { store, list } = setup();
    render(listOf([item('a', 'n: 2 cells have no series', ['a', 'b']), panelWarning('up: 4 series')], list));
    fireEvent.pointerEnter(rows()[0]);
    expect(store.get().warning?.cells).toEqual(['a', 'b']);
    // the pointer is still on the list, in the margin above the next row
    move(rows()[0], rows()[0].parentElement!);
    expect(store.get().warning).toBeNull();
    // a panel-level row takes the light and lights nothing
    fireEvent.pointerEnter(rows()[0]);
    move(rows()[0], rows()[1]);
    expect(store.get().warning?.cells).toEqual([]);
  });

  it('a count change (a new text, the same key) keeps the row, its focus and its light', () => {
    const { store, list } = setup();
    const view = render(listOf([item('k', 'n: 1 cell has no series', ['a'])], list));
    const row = rows()[0];
    act(() => row.focus());
    expect(store.get().warning?.cells).toEqual(['a']);
    view.rerender(listOf([item('k', 'n: 2 cells have no series', ['a', 'b'])], list));
    expect(rows()[0]).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(store.get().warning?.cells).toEqual(['a', 'b']);
  });

  it('rows with the same text: a row added before them or the removal of one keeps the focus and the light', () => {
    const { store, list } = setup();
    const first = item('k1', 'n: 1 cell has no series', ['a']);
    const second = item('k2', 'n: 1 cell has no series', ['b']);
    const view = render(listOf([first, second], list));
    const row = rows()[1];
    act(() => row.focus());
    expect(store.get().warning?.cells).toEqual(['b']);
    view.rerender(listOf([item('k0', 'm: 1 cell has no series', ['c']), first, second], list));
    expect(document.activeElement).toBe(row);
    expect(store.get().warning?.cells).toEqual(['b']);
    view.rerender(listOf([second], list));
    expect(rows()[0]).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(store.get().warning?.cells).toEqual(['b']);
  });

  it('a refresh of the cells of the focused row lights the new cells; a row that goes clears', () => {
    const { store, list } = setup();
    const view = render(listOf([item('k', 'n: 1 cell has no series', ['a']), panelWarning('p')], list));
    act(() => rows()[0].focus());
    view.rerender(listOf([item('k', 'n: 1 cell has no series', ['b']), panelWarning('p')], list));
    expect(store.get().warning?.cells).toEqual(['b']);
    view.rerender(listOf([panelWarning('p')], list));
    expect(store.get().warning).toBeNull();
  });

  describe('report warnings, as the panel builds them (groupReport, groupIdentity)', () => {
    const fromReport = (entries: ReportEntry[]): WarningItem[] =>
      groupReport(entries).map((group) => ({
        ...groupIdentity(group),
        text: `${group.entries[0].kind} ${group.entries[0].kind === 'no-series' ? group.entries[0].use : ''}`,
        cells: groupCells(group, new Map()),
      }));
    const noSeries = (use: string, cellIds: string[]): ReportEntry => ({
      kind: 'no-series',
      cls: 'device',
      use,
      cellIds,
    });
    const STATUS = 'classes.device.status';
    const ROW = 'classes.device.rows[0]';
    const rowOf = (use: string) => rows().find((r) => r.textContent!.includes(use))!;

    it('two groups of one cause with different uses have different keys; one resolves, the other keeps its focus and light', () => {
      const { store, list } = setup();
      const both = fromReport([noSeries(STATUS, ['a']), noSeries(ROW, ['b'])]);
      expect(both).toHaveLength(2);
      expect(both[0].key).not.toBe(both[1].key);
      const view = render(listOf(both, list));
      const row = rowOf(STATUS);
      act(() => row.focus());
      expect(store.get().warning?.cells).toEqual(['a']);
      // the other warning resolves
      view.rerender(listOf(fromReport([noSeries(STATUS, ['a'])]), list));
      expect(rowOf(STATUS)).toBe(row);
      expect(document.activeElement).toBe(row);
      expect(store.get().warning?.cells).toEqual(['a']);
      // the focused warning resolves: its light goes, and it does not move to the other warning
      view.rerender(listOf(both, list));
      view.rerender(listOf(fromReport([noSeries(ROW, ['b'])]), list));
      expect(store.get().warning).toBeNull();
    });

    it('a many-series count change keeps the key, the focus and the light', () => {
      const { store, list } = setup();
      const many = (count: number, cells: string[]): ReportEntry => ({
        kind: 'many-series',
        cls: 'device',
        use: STATUS,
        cells: cells.map((id) => ({ id, count })),
      });
      const before = fromReport([many(2, ['a'])]);
      const after = fromReport([many(3, ['a', 'b'])]);
      expect(after[0].key).toBe(before[0].key);
      const view = render(listOf(before, list));
      const row = rows()[0];
      act(() => row.focus());
      view.rerender(listOf(after, list));
      expect(rows()[0]).toBe(row);
      expect(document.activeElement).toBe(row);
      expect(store.get().warning?.cells).toEqual(['a', 'b']);
    });

    it('two groups that merge (the same cells now): the light of either one stays on the merged group', () => {
      const { store, list } = setup();
      const split = fromReport([noSeries(STATUS, ['a']), noSeries(ROW, ['b'])]);
      const merged = fromReport([noSeries(STATUS, ['a']), noSeries(ROW, ['a'])]);
      expect(merged).toHaveLength(1);
      // the merged group has the key of one part and the identities of both
      expect(split.map((w) => w.key)).toContain(merged[0].key);
      expect([...merged[0].ids!].sort()).toEqual(split.map((w) => w.key).sort());
      const other = split.find((w) => w.key !== merged[0].key)!;
      const view = render(listOf(split, list));
      fireEvent.pointerEnter(rows()[split.indexOf(other)]);
      expect(store.get().warning?.cells).toEqual(other.cells);
      view.rerender(listOf(merged, list));
      expect(store.get().warning).toMatchObject({ owner: 'list', cells: ['a'] });
      // the claim moved to the merged row: its leave clears
      fireEvent.pointerLeave(rows()[0]);
      expect(store.get().warning).toBeNull();
    });

    it('merge, then the claimed warning resolves: the light goes, it does not stay on the other warning', () => {
      const { store, list } = setup();
      const split = fromReport([noSeries(STATUS, ['a']), noSeries(ROW, ['b'])]);
      const view = render(listOf(split, list));
      fireEvent.pointerEnter(rowOf(STATUS));
      expect(store.get().warning?.cells).toEqual(['a']);
      // the two uses merge (the same cells): the merged group has the key of the rows[0] use
      const merged = fromReport([noSeries(STATUS, ['a']), noSeries(ROW, ['a'])]);
      expect(merged[0].key).toBe(split.find((w) => w.text.includes(ROW))!.key);
      view.rerender(listOf(merged, list));
      expect(store.get().warning?.cells).toEqual(['a']);
      // the status use has series again: only the rows[0] warning stays, which nobody claimed
      view.rerender(listOf(fromReport([noSeries(ROW, ['b'])]), list));
      expect(store.get().warning).toBeNull();
    });

    it('merge, then split: the light stays with the part of the claimed use', () => {
      const { store, list } = setup();
      const view = render(listOf(fromReport([noSeries(STATUS, ['a']), noSeries(ROW, ['b'])]), list));
      fireEvent.pointerEnter(rowOf(STATUS));
      view.rerender(listOf(fromReport([noSeries(STATUS, ['a']), noSeries(ROW, ['a'])]), list));
      expect(store.get().warning?.cells).toEqual(['a']);
      view.rerender(listOf(fromReport([noSeries(STATUS, ['c']), noSeries(ROW, ['b'])]), list));
      expect(store.get().warning).toMatchObject({ owner: 'list', cells: ['c'] });
      // the claim is on the status row again: its leave clears
      fireEvent.pointerLeave(rowOf(STATUS));
      expect(store.get().warning).toBeNull();
    });
  });

  describe('with the status band: the last pointer enter or focus has the light', () => {
    const cause = (cellIds: string[]): BandRowV4 => ({
      key: 'no-data-q',
      text: `No data · q: ${cellIds.length} cells`,
      refId: 'q',
      count: cellIds.length,
      severity: 'missing',
      cellIds,
    });
    const both = (lights: ReturnType<typeof setup>, bandCells: string[], listCells: string[] = ['x']) => (
      <>
        <StatusBand
          rowsV4={[cause(bandCells)]}
          layout={bandLayout(1, 3, false, 600)}
          expanded={false}
          onToggle={() => {}}
          light={lights.band}
        />
        <CornerControls
          bandHeight={0}
          zoomed={false}
          editing={false}
          width={600}
          warnings={[item('k', 'n: 1 cell has no series', listCells)]}
          light={lights.list}
          onReset={() => {}}
          onEditBindings={() => {}}
          onRowHeight={() => {}}
        />
      </>
    );
    const bandRow = () => screen.getByTestId('dmap-status-band').querySelector<HTMLElement>('.dmap-status-summary')!;
    const faded = () => screen.getByTestId('dmap-warning-list').classList.contains(LIST_FADED);

    it('the pointer on a band row, then the focus on a list row: a band refresh does not take the light back', () => {
      // (a focus on a band row closes the pinned list: the pointer is what stays on the band)
      const lights = setup();
      const view = render(both(lights, ['a']));
      fireEvent.click(screen.getByTestId('dmap-warning-badge'));
      fireEvent.pointerEnter(bandRow());
      expect(lights.store.get().warning).toMatchObject({ owner: 'band', cells: ['a'] });
      expect(faded()).toBe(false);
      act(() => rows()[0].focus());
      expect(lights.store.get().warning).toMatchObject({ owner: 'list', cells: ['x'] });
      expect(faded()).toBe(true);
      view.rerender(both(lights, ['b']));
      expect(lights.store.get().warning).toMatchObject({ owner: 'list', cells: ['x'] });
      expect(faded()).toBe(true);
      // the same band row claims the light again, with unchanged cells: a new pointer enter on it
      fireEvent.pointerLeave(bandRow());
      fireEvent.pointerEnter(bandRow());
      expect(lights.store.get().warning).toMatchObject({ owner: 'band', cells: ['b'] });
      expect(faded()).toBe(false);
    });

    it('focus on a list row, then the pointer on a band row: a list refresh does not take the light back', () => {
      const lights = setup();
      const view = render(both(lights, ['a']));
      fireEvent.click(screen.getByTestId('dmap-warning-badge'));
      act(() => rows()[0].focus());
      expect(faded()).toBe(true);
      fireEvent.pointerEnter(bandRow());
      expect(lights.store.get().warning).toMatchObject({ owner: 'band', cells: ['a'] });
      expect(faded()).toBe(false);
      view.rerender(both(lights, ['a'], ['y']));
      expect(lights.store.get().warning).toMatchObject({ owner: 'band', cells: ['a'] });
      expect(faded()).toBe(false);
    });
  });

  it('the pinned list fades while a row with cells is lit; a row with no cells does not fade it', () => {
    const { list } = setup();
    render(
      <CornerControls
        bandHeight={0}
        zoomed={false}
        editing={false}
        width={600}
        warnings={[item('k', 'n: 1 cell has no series', ['a']), panelWarning('p')]}
        light={list}
        onReset={() => {}}
        onEditBindings={() => {}}
        onRowHeight={() => {}}
      />
    );
    fireEvent.click(screen.getByTestId('dmap-warning-badge'));
    const box = () => screen.getByTestId('dmap-warning-list');
    expect(box().classList.contains(LIST_FADED)).toBe(false);
    fireEvent.pointerEnter(rows()[0]);
    expect(box().classList.contains(LIST_FADED)).toBe(true);
    move(rows()[0], rows()[1]);
    expect(box().classList.contains(LIST_FADED)).toBe(false);
    move(rows()[1], rows()[0].parentElement!);
    act(() => rows()[0].focus());
    expect(box().classList.contains(LIST_FADED)).toBe(true);
    act(() => rows()[0].blur());
    expect(box().classList.contains(LIST_FADED)).toBe(false);
  });
});
