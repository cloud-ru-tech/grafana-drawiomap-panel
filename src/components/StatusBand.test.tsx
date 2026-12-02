import React from 'react';
import { createTheme } from '@grafana/data';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StatusView } from '../binding/status';
import type { PatchMap, StatusV4Fields } from '../types';
import { STALE_MARKER } from '../binding/color';
import { BAND_ROW, bandLayout, bandRowsV4, StatusBand } from './StatusBand';
import { createHighlightStore } from '../legend/highlightStore';
import { rowLight } from './rowHighlight';

vi.mock('@grafana/ui', () => ({
  useTheme2: () => createTheme(),
  useStyles2: (fn: (theme: ReturnType<typeof createTheme>) => unknown) => fn(createTheme()),
}));

describe('bandLayout', () => {
  it('shows all causes up to the cap, then the most severe causes and a "+k more" row', () => {
    expect(bandLayout(0, 3, false, 600)).toMatchObject({ causes: 0, toggle: false, height: 0 });
    expect(bandLayout(2, 3, false, 600)).toMatchObject({ causes: 2, hidden: 0, toggle: false });
    expect(bandLayout(5, 3, false, 600)).toMatchObject({ causes: 2, hidden: 3, toggle: true });
    expect(bandLayout(5, 0, false, 600).height).toBe(0);
  });
  it('a cap of one row shows only the toggle row', () => {
    const layout = bandLayout(4, 1, false, 600);
    expect(layout).toMatchObject({ causes: 0, hidden: 4, toggle: true });
    expect(layout.height).toBeLessThan(2 * BAND_ROW);
  });
  it('never takes more than half of a short panel', () => {
    for (const height of [40, 60, 100]) {
      for (const count of [1, 3, 9]) {
        for (const expanded of [false, true]) {
          const layout = bandLayout(count, 3, expanded, height);
          expect(layout.height).toBeLessThanOrEqual(Math.max(BAND_ROW + 4, height / 2));
        }
      }
    }
    expect(bandLayout(3, 3, false, 60)).toMatchObject({ causes: 0, hidden: 3, toggle: true });
  });
});

type V4Status = StatusView & StatusV4Fields;
const v4 = (refId: string, severity: StatusView['state'], text: string, reason = ''): V4Status => ({
  state: severity,
  severity,
  reason,
  queryIds: [],
  conditionKey: '',
  coverage: { available: 1, expected: 1 },
  refId,
  text,
});
const patchesOf = (list: Array<[string, V4Status]>): PatchMap =>
  new Map(list.map(([cellId, statusView]) => [cellId, { cellId, scope: { cell: {} }, urls: [], statusView }]));

describe('bandRowsV4', () => {
  it('gives no rows while "Loading data" is the only reason (the first load), and keeps it next to another reason', () => {
    const loading = (cellId: string, refId: string): [string, V4Status] => [
      cellId,
      v4(refId, 'missing', '–', 'Loading data'),
    ];
    expect(bandRowsV4(patchesOf([loading('a', 'up'), loading('b', 'up'), loading('c', 'cpu')]))).toEqual([]);
    expect(
      bandRowsV4(patchesOf([loading('a', 'up'), ['b', v4('cpu', 'down', '–', 'No data')]])).map((r) => r.text)
    ).toEqual(['No data · cpu: 1 cell', 'Loading data · up: 1 cell']);
  });
  it('counts a cell once when its patch repeats under two keys, and sorts by the count of cells', () => {
    const patches: PatchMap = new Map([
      ...patchesOf([
        ['a', v4('scrape_up', 'down', 'Offline')],
        ['b', v4('scrape_up', 'down', 'Offline')],
        ['c', v4('scrape_up', 'down', 'Offline')],
        ['d', v4('scrape_up', 'down', 'Degraded')],
        ['e', v4('scrape_up', 'down', 'Degraded')],
      ]),
      ...[...patchesOf([['a', v4('scrape_up', 'down', 'Offline')]])].map(([, patch]): [string, typeof patch] => [
        'again',
        patch,
      ]),
    ]);
    expect(bandRowsV4(patches).map((r) => [r.text, r.count])).toEqual([
      ['Offline · scrape_up: 3 cells', 3],
      ['Degraded · scrape_up: 2 cells', 2],
    ]);
  });
  it('gives one row per text and refId, with the band text of spec 3.4', () => {
    const rows = bandRowsV4(
      patchesOf([
        ['n1', v4('scrape_up', 'down', 'Offline')],
        ['n2', v4('scrape_up', 'down', 'Offline')],
      ])
    );
    expect(rows).toEqual([
      {
        // the key has no count: a refresh that changes the count keeps the row
        key: JSON.stringify(['down', 'Offline', 'scrape_up']),
        text: 'Offline · scrape_up: 2 cells',
        refId: 'scrape_up',
        count: 2,
        severity: 'down',
        cellIds: ['n1', 'n2'],
      },
    ]);
  });
  it('lists only the rows that are not normal, worst first, then the most cells first', () => {
    const rows = bandRowsV4(
      patchesOf([
        ['n1', v4('cpu', 'warning', '81%')],
        ['n2', v4('cpu', 'normal', '12%')],
        ['n3', v4('temp', 'missing', '–', 'Query failed')],
        ['n4', v4('cpu', 'critical', '97%')],
        ['n5', v4('mem', 'warning', 'High')],
        ['n6', v4('mem', 'warning', 'High')],
        ['n7', v4('up', 'stale', 'Online')],
      ])
    );
    expect(rows.map((r) => r.text)).toEqual([
      '97% · cpu: 1 cell',
      'High · mem: 2 cells',
      '81% · cpu: 1 cell',
      'Stale · up: 1 cell',
      'Query failed · temp: 1 cell',
    ]);
  });
  it('gives stale cells a Stale row and never groups them under their last fresh text (A10)', () => {
    const rows = bandRowsV4(
      patchesOf([
        ['n1', v4('health', 'stale', 'Healthy', 'Sample is stale')],
        ['n2', v4('health', 'stale', 'Healthy', 'Sample is stale')],
        ['n3', v4('health', 'stale', 'Degraded', 'Sample is stale')],
        ['n4', v4('health', 'warning', 'Healthy')],
      ])
    );
    expect(rows.map((r) => [r.text, r.severity])).toEqual([
      ['Healthy · health: 1 cell', 'warning'],
      ['Stale · health: 3 cells', 'stale'],
    ]);
  });
  it('shows the reason when the cell has no value text', () => {
    const rows = bandRowsV4(patchesOf([['n1', v4('cpu', 'down', '–', 'No data')]]));
    expect(rows.map((r) => r.text)).toEqual(['No data · cpu: 1 cell']);
  });
});

describe('StatusBand', () => {
  it('shows the row text, the state and the count of the row', () => {
    const rows = bandRowsV4(
      patchesOf([
        ['n1', v4('scrape_up', 'down', 'Offline')],
        ['n2', v4('scrape_up', 'down', 'Offline')],
      ])
    );
    render(
      <StatusBand rowsV4={rows} layout={bandLayout(rows.length, 3, false, 600)} expanded={false} onToggle={() => {}} />
    );
    const row = screen.getByTestId('dmap-status-band').querySelector('.dmap-status-summary')!;
    expect(row.textContent).toContain('Offline · scrape_up: 2 cells');
    expect(row.getAttribute('data-dmap-state')).toBe('down');
    expect(row.getAttribute('data-dmap-count')).toBe('2');
  });
  it('marks a stale row with a clock and a no-data row with ?, so the two grey rows differ', () => {
    const rows = bandRowsV4(
      patchesOf([
        ['n1', v4('health', 'stale', 'Healthy', 'Sample is stale')],
        ['n2', v4('health', 'missing', '–', 'No data')],
      ])
    );
    render(
      <StatusBand rowsV4={rows} layout={bandLayout(rows.length, 3, false, 600)} expanded={false} onToggle={() => {}} />
    );
    const marks = [...screen.getByTestId('dmap-status-band').querySelectorAll('.dmap-status-summary')].map((r) => [
      r.getAttribute('data-dmap-state'),
      r.firstElementChild?.textContent,
    ]);
    expect(marks).toEqual(
      expect.arrayContaining([
        ['stale', STALE_MARKER],
        ['missing', '?'],
      ])
    );
  });
  it('counts the cells of the hidden rows in the toggle text', () => {
    const rows = bandRowsV4(
      patchesOf([
        ['n1', v4('a', 'down', 'Offline')],
        ['n2', v4('d', 'critical', '97%')],
        ['n3', v4('d', 'critical', '97%')],
        ['n4', v4('e', 'warning', '81%')],
        ['n5', v4('f', 'warning', 'High')],
      ])
    );
    render(
      <StatusBand rowsV4={rows} layout={bandLayout(rows.length, 2, false, 600)} expanded={false} onToggle={() => {}} />
    );
    expect(screen.getByRole('button').textContent).toBe('+3 more (4 cells)');
  });
});

describe('StatusBand row highlight', () => {
  const setup = () => {
    const store = createHighlightStore();
    return { store, light: rowLight(store, 'band') };
  };
  const band = (patches: PatchMap, light: ReturnType<typeof rowLight>, maxRows = 3) => {
    const rows = bandRowsV4(patches);
    return (
      <StatusBand
        rowsV4={rows}
        layout={bandLayout(rows.length, maxRows, false, 600)}
        expanded={false}
        onToggle={() => {}}
        light={light}
      />
    );
  };
  const items = () => [...screen.getByTestId('dmap-status-band').querySelectorAll<HTMLElement>('.dmap-status-summary')];
  const noData = (id: string): [string, ReturnType<typeof v4>] => [id, v4('q', 'missing', '–', 'No data')];

  it('a move from a cause onto the "+N more" row clears the light (a leave of the row, inside the band)', () => {
    const { store, light } = setup();
    render(
      band(
        patchesOf([
          ['a', v4('q', 'down', 'Offline')],
          noData('b'),
          ['c', v4('r', 'warning', 'High')],
          ['d', v4('s', 'warning', 'Low')],
        ]),
        light,
        2
      )
    );
    const [first] = items();
    fireEvent.pointerEnter(first);
    expect(store.get().warning?.cells).toEqual(['a']);
    // React sends the leave to the cause only, not to the list: the pointer stays in the band
    fireEvent.pointerOut(first, { relatedTarget: screen.getByRole('button') });
    expect(store.get().warning).toBeNull();
  });

  it('a count change of the focused cause keeps the row, its focus and its light', () => {
    const { store, light } = setup();
    const view = render(band(patchesOf([noData('a')]), light));
    const row = items()[0];
    act(() => row.focus());
    expect(store.get().warning?.cells).toEqual(['a']);
    view.rerender(band(patchesOf([noData('a'), noData('b')]), light));
    expect(items()[0]).toBe(row);
    expect(row.textContent).toContain('2 cells');
    expect(document.activeElement).toBe(row);
    expect(store.get().warning?.cells).toEqual(['a', 'b']);
  });

  it('a refresh that swaps the cells of the focused cause lights the new cells', () => {
    const { store, light } = setup();
    const view = render(band(patchesOf([noData('c0'), ['c1', v4('q', 'down', 'Off')]]), light));
    const row = items().find((r) => r.textContent!.includes('No data'))!;
    act(() => row.focus());
    expect(store.get().warning?.cells).toEqual(['c0']);
    view.rerender(band(patchesOf([['c0', v4('q', 'down', 'Off')], noData('c1')]), light));
    expect(store.get().warning?.cells).toEqual(['c1']);
    expect(document.activeElement).toBe(row);
  });

  it('a lit cause that goes clears the light while another stays; it does not light again when it comes back', () => {
    const { store, light } = setup();
    const view = render(band(patchesOf([['a', v4('q', 'down', 'Off')], noData('b')]), light));
    fireEvent.pointerEnter(items()[0]);
    expect(store.get().warning?.cells).toEqual(['a']);
    view.rerender(band(patchesOf([noData('b')]), light));
    expect(store.get().warning).toBeNull();
    view.rerender(band(patchesOf([['a', v4('q', 'down', 'Off')], noData('b')]), light));
    expect(store.get().warning).toBeNull();
  });
});
