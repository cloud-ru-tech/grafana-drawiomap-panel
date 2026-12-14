import React from 'react';
import { createTheme } from '@grafana/data';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CornerControls, LIST_FADED } from './CornerControls';
import { CONTROL_OPEN_ATTR } from '../interact/useCardState';
import { createHighlightStore, type ProblemHighlight } from '../legend/highlightStore';
import { ProblemList } from './ProblemList';
import type { ProblemItem, ProblemSeverity } from '../problems/types';
import { groupCells, groupIdentity, groupReport } from '../problems/reportView';
import type { ReportEntry } from '../config/report';

let currentTheme = createTheme();

vi.mock('@grafana/ui', () => ({
  useTheme2: () => currentTheme,
  useStyles2: (fn: (theme: ReturnType<typeof createTheme>) => unknown) => fn(currentTheme),
  Button: ({ children }: { children?: React.ReactNode }) => <button>{children}</button>,
  Icon: (props: { name?: string }) => <span data-icon={props.name} />,
  Tooltip: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  IconButton: (props: {
    'aria-label'?: string;
    'aria-disabled'?: boolean | 'true' | 'false';
    tooltip?: string;
    'data-testid'?: string;
    disabled?: boolean;
    onClick?: () => void;
  }) => (
    <button
      aria-label={props['aria-label'] ?? props.tooltip}
      aria-disabled={props['aria-disabled']}
      data-testid={props['data-testid']}
      disabled={props.disabled}
      onClick={props.onClick}
    />
  ),
}));

const problem = (
  key: string,
  summary: string,
  details = '',
  opts: Partial<
    Pick<ProblemItem, 'severity' | 'group' | 'scope' | 'cells' | 'ids' | 'stale' | 'staleExpression' | 'detailParts'>
  > = {}
): ProblemItem => ({
  key,
  summary,
  details,
  severity: opts.severity ?? 'warning',
  group: opts.group ?? 'data',
  scope: opts.scope ?? 'cell',
  cells: opts.cells ?? [],
  ...(opts.detailParts ? { detailParts: opts.detailParts } : {}),
  ...(opts.ids ? { ids: opts.ids } : {}),
  ...(opts.stale ? { stale: opts.stale } : {}),
  ...(opts.staleExpression ? { staleExpression: opts.staleExpression } : {}),
});

const SAMPLE_PROBLEMS: ProblemItem[] = [
  problem('p1', 'Override "x": the diagram has no such cell', 'Remove overrides.x.', {
    severity: 'warning',
    scope: 'panel',
  }),
  problem('p2', '2 cells show old data: query A', 'Old data details.', {
    severity: 'stale',
    cells: ['a', 'b'],
  }),
];

const corner = (problems: ProblemItem[], staleColor = '#888888') => (
  <CornerControls
    zoomed={false}
    editing={false}
    width={600}
    problems={problems}
    staleColor={staleColor}
    onReset={() => {}}
    onEditBindings={() => {}}
    onRowHeight={() => {}}
  />
);

function setup(problems = SAMPLE_PROBLEMS, staleColor = '#888888') {
  const view = render(corner(problems, staleColor));
  return Object.assign(screen.getByTestId('dmap-problem-icon'), { rerender: view.rerender });
}
const tip = () => screen.queryByTestId('dmap-problem-tooltip');
const list = () => screen.queryByTestId('dmap-problem-list');

const FAILED_PROBLEM = problem(
  'f1',
  'VictoriaMetrics is not reachable: 2 cells have no data',
  'Grafana cannot find the host of VictoriaMetrics.\nQueries:\n• query up: up\nError: no such host.\nMake sure that the URL in the datasource settings is correct.',
  { severity: 'error', scope: 'panel', cells: ['a', 'b'] }
);

describe('the problem icon and tooltip', () => {
  afterEach(() => {
    currentTheme = createTheme();
    vi.useRealTimers();
  });

  it('uses exclamation-triangle icon, accessible name, no native title, and worst severity colour', () => {
    const icon = setup();
    expect(icon.hasAttribute('title')).toBe(false);
    // the name says the worst severity: the colour alone does not reach every reader
    expect(icon.getAttribute('aria-label')).toBe('2 problems, worst: warning');
    expect(icon.getAttribute('data-dmap-severity')).toBe('warning');
    expect(icon.querySelector('[data-icon="exclamation-triangle"]')).not.toBeNull();
    expect(icon.textContent).toBe('2');

    // Worst severity colours in both light and dark themes
    for (const mode of ['light', 'dark'] as const) {
      currentTheme = createTheme({ colors: { mode } });
      icon.rerender(corner([FAILED_PROBLEM, SAMPLE_PROBLEMS[0]]));
      expect(icon.getAttribute('aria-label')).toBe('2 problems, worst: error');
      expect(icon.getAttribute('data-dmap-severity')).toBe('error');
      expect(icon.style.color).toBeTruthy();

      icon.rerender(corner([SAMPLE_PROBLEMS[1]], 'rgb(120, 120, 120)'));
      expect(icon.getAttribute('aria-label')).toBe('1 problem, worst: stale');
      expect(icon.getAttribute('data-dmap-severity')).toBe('stale');
      expect(icon.style.color).toBe('rgb(120, 120, 120)');
    }
  });

  it('opens tooltip on pointerenter with no timer and closes on pointerleave', () => {
    vi.useFakeTimers();
    const icon = setup();
    fireEvent.pointerEnter(icon, { pointerType: 'mouse' });
    expect(tip()).not.toBeNull();
    expect(icon.getAttribute('aria-describedby')).toBe(tip()!.id);
    fireEvent.pointerLeave(icon, { pointerType: 'mouse' });
    expect(tip()).toBeNull();
    expect(icon.hasAttribute('aria-describedby')).toBe(false);
  });

  it('shows every problem short line in the tooltip without removed UI chrome', () => {
    const icon = setup([FAILED_PROBLEM, SAMPLE_PROBLEMS[1]]);
    fireEvent.pointerEnter(icon, { pointerType: 'mouse' });
    const lines = Array.from(tip()!.children).map((line) => line.textContent);
    expect(lines).toEqual([FAILED_PROBLEM.summary, SAMPLE_PROBLEMS[1].summary]);
    expect(tip()!.textContent).not.toContain('Click or press Enter for details');
  });

  it('opens on keyboard focus', () => {
    const icon = setup();
    act(() => icon.focus());
    expect(tip()).not.toBeNull();
    act(() => icon.blur());
    expect(tip()).toBeNull();
  });

  it('a tap opens the pinned list and no tooltip; a second tap closes it', () => {
    const icon = setup();
    fireEvent.pointerDown(icon, { pointerType: 'touch' });
    act(() => icon.focus());
    expect(tip()).toBeNull();
    fireEvent.click(icon);
    expect(tip()).toBeNull();
    expect(list()).not.toBeNull();
    expect(icon.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(icon);
    expect(list()).toBeNull();
  });

  it('Esc closes the tooltip', () => {
    const icon = setup();
    fireEvent.pointerEnter(icon, { pointerType: 'mouse' });
    expect(tip()).not.toBeNull();
    fireEvent.keyDown(icon, { key: 'Escape' });
    expect(tip()).toBeNull();
  });

  it('does not come back with the next problems after the icon went away under the pointer', () => {
    const icon = setup();
    fireEvent.pointerEnter(icon, { pointerType: 'mouse' });
    expect(tip()).not.toBeNull();
    // a refresh with no problems removes the icon: React sends no pointerleave
    icon.rerender(corner([]));
    expect(tip()).toBeNull();
    icon.rerender(corner(SAMPLE_PROBLEMS));
    expect(tip()).toBeNull();
  });

  it('a click pins the problem list; disclosure renders plugin prose code while keeping user backticks verbatim; Esc, close, and outside click close it', () => {
    const codeProblem = problem(
      'p-code',
      'Config setting is not valid',
      'Expression: SELECT `host` FROM t. Change `classes.r.match` in draw.io.',
      {
        detailParts: [
          { text: 'Expression: SELECT `host` FROM t. ', kind: 'literal' },
          { text: 'Change `classes.r.match` in draw.io.', kind: 'prose' },
        ],
      }
    );
    const backtickFailure = problem(
      'f-backticks',
      'Loki rejects query A: 1 cell has no data',
      'Loki did not accept the text of the query.\nQueries: query A: {job="x"} |= `error`.\nError: parse error near `error`.\nCorrect the query text in panel edit.',
      { severity: 'error', scope: 'panel', cells: ['a'] }
    );
    const icon = setup([backtickFailure, codeProblem]);
    fireEvent.pointerEnter(icon, { pointerType: 'mouse' });
    fireEvent.click(icon);
    expect(tip()).toBeNull();
    const dialog = list()!.querySelector('[role="dialog"]');
    expect(document.activeElement).toBe(dialog);
    expect(list()!.textContent).toContain('2 problems');
    const items = screen.getAllByTestId('dmap-problem-item');
    expect(items).toHaveLength(2);
    const toggle = items[0].querySelector('button')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('dmap-problem-details')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const failureDetails = screen.getByTestId('dmap-problem-details');
    // User query expressions and datasource errors keep literal backticks untouched and emit no <code>.
    expect(failureDetails.querySelectorAll('code')).toHaveLength(0);
    expect(failureDetails.textContent).toBe(backtickFailure.details);

    // Inline backtick spans render as <code> only in plugin prose; literal expression parts keep their backticks.
    fireEvent.click(items[1].querySelector('button')!);
    const codeDetails = screen.getAllByTestId('dmap-problem-details')[1];
    expect(Array.from(codeDetails.querySelectorAll('code')).map((el) => el.textContent)).toEqual(['classes.r.match']);
    expect(codeDetails.textContent).toBe('Expression: SELECT `host` FROM t. Change classes.r.match in draw.io.');

    // hovering the icon while pinned shows no tooltip
    fireEvent.pointerEnter(icon, { pointerType: 'mouse' });
    expect(tip()).toBeNull();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(icon);

    fireEvent.keyDown(icon, { key: 'Enter' });
    expect(list()).not.toBeNull();
    fireEvent.click(screen.getByTestId('dmap-problem-close'));
    expect(list()).toBeNull();

    fireEvent.click(icon);
    fireEvent.pointerDown(document.body);
    expect(list()).toBeNull();
  });

  it('each row of the list says its severity in words for a screen reader, beside the coloured dot', () => {
    const icon = setup([FAILED_PROBLEM, ...SAMPLE_PROBLEMS]);
    fireEvent.click(icon);
    const rows = screen.getAllByTestId('dmap-problem-item');
    expect(rows.map((row) => row.querySelector('[data-testid="dmap-problem-severity"]')?.textContent)).toEqual([
      'error: ',
      'warning: ',
      'stale: ',
    ]);
    // the word is part of the name of the row button, before the short line; the dot stays hidden from the reader
    const toggle = rows[0].querySelector('button')!;
    expect(toggle.textContent).toContain(`error: ${FAILED_PROBLEM.summary}`);
    expect(toggle.querySelector('[aria-hidden="true"][style*="background"]')).not.toBeNull();
  });

  it('marks the icon button while its list is pinned: the card of the panel knows that the open list is its own', () => {
    const icon = setup();
    const cornerEl = screen.getByTestId('dmap-corner');
    const marked = () => cornerEl.querySelector(`[${CONTROL_OPEN_ATTR}]`);
    expect(marked()).toBeNull();
    fireEvent.click(icon);
    expect(marked()).toBe(icon);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(marked()).toBeNull();
  });

  it('computes stale sample age at render time when disclosed', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const staleProb = problem('stale-1', '1 cell shows old data: query A', 'Fallback', {
      severity: 'stale',
      cells: ['a'],
      stale: { sampleAt: 700_000, freshnessMs: 120_000, relativeRange: true, rangeTo: 1_000_000 },
    });
    const icon = setup([staleProb]);
    fireEvent.click(icon);
    fireEvent.click(screen.getAllByTestId('dmap-problem-item')[0].querySelector('button')!);
    expect(screen.getByTestId('dmap-problem-details').textContent).toContain(
      'The last value is 5m old. The limit is 2m.'
    );
  });
});

describe('the problem list highlight', () => {
  const item = (key: string, summary: string, cells: string[], severity: ProblemSeverity = 'warning'): ProblemItem =>
    problem(key, summary, 'Cause and fix.', { cells, severity });
  const listOf = (problems: ProblemItem[], light: ProblemHighlight) => (
    <ProblemList problems={problems} onClose={() => {}} light={light} />
  );
  const rows = () => screen.getAllByTestId('dmap-problem-item');
  const buttonOf = (row: HTMLElement) => row.querySelector('button')!;
  /** A pointer move from one element to another one: React sends leave and enter only up to the shared parent. */
  const move = (from: Element, to: Element) => fireEvent.pointerOut(from, { relatedTarget: to });

  it('a move from a row into the gap between rows (the list) clears the light', () => {
    const store = createHighlightStore();
    render(listOf([item('a', '2 cells have no data', ['a', 'b']), item('p', 'panel problem', [])], store));
    fireEvent.pointerEnter(rows()[0]);
    expect(store.get().problem?.cells).toEqual(['a', 'b']);
    move(rows()[0], rows()[0].parentElement!);
    expect(store.get().problem).toBeNull();
    fireEvent.pointerEnter(rows()[0]);
    move(rows()[0], rows()[1]);
    expect(store.get().problem?.cells).toEqual([]);
  });

  it('a count change (a new text, the same key) keeps the row, its focus and its light', () => {
    const store = createHighlightStore();
    const view = render(listOf([item('k', '1 cell has no data', ['a'])], store));
    const btn = buttonOf(rows()[0]);
    act(() => btn.focus());
    expect(store.get().problem?.cells).toEqual(['a']);
    view.rerender(listOf([item('k', '2 cells have no data', ['a', 'b'])], store));
    expect(buttonOf(rows()[0])).toBe(btn);
    expect(document.activeElement).toBe(btn);
    expect(store.get().problem?.cells).toEqual(['a', 'b']);
  });

  it('rows with the same text: a row added before them or the removal of one keeps the focus and the light', () => {
    const store = createHighlightStore();
    const first = item('k1', '1 cell has no data', ['a']);
    const second = item('k2', '1 cell has no data', ['b']);
    const view = render(listOf([first, second], store));
    const btn = buttonOf(rows()[1]);
    act(() => btn.focus());
    expect(store.get().problem?.cells).toEqual(['b']);
    view.rerender(listOf([item('k0', '1 cell has no data', ['c']), first, second], store));
    expect(document.activeElement).toBe(btn);
    expect(store.get().problem?.cells).toEqual(['b']);
    view.rerender(listOf([second], store));
    expect(buttonOf(rows()[0])).toBe(btn);
    expect(document.activeElement).toBe(btn);
    expect(store.get().problem?.cells).toEqual(['b']);
  });

  it('a refresh of the cells of the focused row lights the new cells; a row that goes clears', () => {
    const store = createHighlightStore();
    const view = render(listOf([item('k', '1 cell has no data', ['a']), item('p', 'panel', [])], store));
    act(() => buttonOf(rows()[0]).focus());
    view.rerender(listOf([item('k', '1 cell has no data', ['b']), item('p', 'panel', [])], store));
    expect(store.get().problem?.cells).toEqual(['b']);
    view.rerender(listOf([item('p', 'panel', [])], store));
    expect(store.get().problem).toBeNull();
  });

  describe('report problems, as the panel builds them (groupReport, groupIdentity)', () => {
    const fromReport = (entries: ReportEntry[]): ProblemItem[] =>
      groupReport(entries).map((group) => ({
        ...groupIdentity(group),
        summary: `${group.entries[0].kind} ${group.entries[0].kind === 'no-series' ? group.entries[0].use : ''}`,
        details: 'Cause and fix.',
        severity: 'warning',
        group: 'setup',
        scope: 'cell',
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
      const store = createHighlightStore();
      const both = fromReport([noSeries(STATUS, ['a']), noSeries(ROW, ['b'])]);
      expect(both).toHaveLength(2);
      expect(both[0].key).not.toBe(both[1].key);
      const view = render(listOf(both, store));
      const btn = buttonOf(rowOf(STATUS));
      act(() => btn.focus());
      expect(store.get().problem?.cells).toEqual(['a']);
      view.rerender(listOf(fromReport([noSeries(STATUS, ['a'])]), store));
      expect(buttonOf(rowOf(STATUS))).toBe(btn);
      expect(document.activeElement).toBe(btn);
      expect(store.get().problem?.cells).toEqual(['a']);
      view.rerender(listOf(both, store));
      view.rerender(listOf(fromReport([noSeries(ROW, ['b'])]), store));
      expect(store.get().problem).toBeNull();
    });

    it('two groups that merge (the same cells now): the light of either one stays on the merged group', () => {
      const store = createHighlightStore();
      const split = fromReport([noSeries(STATUS, ['a']), noSeries(ROW, ['b'])]);
      const merged = fromReport([noSeries(STATUS, ['a']), noSeries(ROW, ['a'])]);
      expect(merged).toHaveLength(1);
      expect(split.map((w) => w.key)).toContain(merged[0].key);
      expect([...merged[0].ids!].sort()).toEqual(split.map((w) => w.key).sort());
      const other = split.find((w) => w.key !== merged[0].key)!;
      const view = render(listOf(split, store));
      fireEvent.pointerEnter(rows()[split.indexOf(other)]);
      expect(store.get().problem?.cells).toEqual(other.cells);
      view.rerender(listOf(merged, store));
      expect(store.get().problem).toMatchObject({ cells: ['a'] });
      fireEvent.pointerLeave(rows()[0]);
      expect(store.get().problem).toBeNull();
    });
  });

  it('the pinned list fades while a row with cells is lit; a row with no cells does not fade it', () => {
    const store = createHighlightStore();
    render(
      <CornerControls
        zoomed={false}
        editing={false}
        width={600}
        problems={[item('k', '1 cell has no data', ['a']), item('p', 'panel', [])]}
        light={store}
        onReset={() => {}}
        onEditBindings={() => {}}
        onRowHeight={() => {}}
      />
    );
    fireEvent.click(screen.getByTestId('dmap-problem-icon'));
    const box = () => screen.getByTestId('dmap-problem-list');
    expect(box().classList.contains(LIST_FADED)).toBe(false);
    fireEvent.pointerEnter(rows()[0]);
    expect(box().classList.contains(LIST_FADED)).toBe(true);
    move(rows()[0], rows()[1]);
    expect(box().classList.contains(LIST_FADED)).toBe(false);
    move(rows()[1], rows()[0].parentElement!);
    act(() => buttonOf(rows()[0]).focus());
    expect(box().classList.contains(LIST_FADED)).toBe(true);
    act(() => buttonOf(rows()[0]).blur());
    expect(box().classList.contains(LIST_FADED)).toBe(false);
  });
});

describe('zoom controls in the corner row', () => {
  it('groups Zoom in and Zoom out from the initial view, appends Reset zoom when zoomed, and respects disabled bounds', () => {
    const onZoomIn = vi.fn();
    const onZoomOut = vi.fn();
    const onReset = vi.fn();
    const view = render(
      <CornerControls
        zoomed={false}
        zoomControls
        editing={false}
        width={600}
        problems={[]}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        canZoomIn
        canZoomOut
        onReset={onReset}
        onEditBindings={() => {}}
        onRowHeight={() => {}}
      />
    );
    const group = screen.getByRole('group', { name: 'Zoom' });
    const zoomIn = screen.getByRole('button', { name: 'Zoom in' }) as HTMLButtonElement;
    const zoomOut = screen.getByRole('button', { name: 'Zoom out' }) as HTMLButtonElement;
    expect(group.contains(zoomIn)).toBe(true);
    expect(group.contains(zoomOut)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Reset zoom' })).toBeNull();
    fireEvent.click(zoomIn);
    fireEvent.click(zoomOut);
    expect(onZoomIn).toHaveBeenCalledTimes(1);
    expect(onZoomOut).toHaveBeenCalledTimes(1);

    act(() => zoomIn.focus());
    expect(document.activeElement).toBe(zoomIn);

    view.rerender(
      <CornerControls
        zoomed
        zoomControls
        editing={false}
        width={600}
        problems={[]}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        canZoomIn={false}
        canZoomOut
        onReset={onReset}
        onEditBindings={() => {}}
        onRowHeight={() => {}}
      />
    );
    const reset = screen.getByRole('button', { name: 'Reset zoom' });
    expect(group.contains(reset)).toBe(true);
    const zoomInAtLimit = screen.getByRole('button', { name: 'Zoom in' }) as HTMLButtonElement;
    // aria-disabled keeps keyboard focus on the button at the zoom limit while blocking clicks
    expect(zoomInAtLimit.getAttribute('aria-disabled')).toBe('true');
    expect(zoomInAtLimit.disabled).toBe(false);
    expect(document.activeElement).toBe(zoomInAtLimit);
    fireEvent.click(zoomInAtLimit);
    expect(onZoomIn).toHaveBeenCalledTimes(1);
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledTimes(1);

    // zoomControls false hides +/− while keeping Reset zoom when zoomed
    view.rerender(
      <CornerControls
        zoomed
        zoomControls={false}
        editing={false}
        width={600}
        problems={[]}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        onReset={onReset}
        onEditBindings={() => {}}
        onRowHeight={() => {}}
      />
    );
    expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zoom out' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeTruthy();
  });
});

describe('the Highlight by control in the corner row', () => {
  const groups = [{ entry: 'rack', values: [{ key: '["rack-14"]', label: 'rack-14', cells: ['a'] }] }];
  const withHighlight = (g: typeof groups, onRowHeight = () => {}) => (
    <CornerControls
      zoomed={false}
      editing={false}
      width={600}
      problems={[]}
      highlightGroups={g}
      selection={createHighlightStore()}
      onReset={() => {}}
      onEditBindings={() => {}}
      onRowHeight={onRowHeight}
    />
  );

  it('is hidden with no values, and the row with it', () => {
    render(withHighlight([]));
    expect(screen.queryByTestId('dmap-highlight-by')).toBeNull();
    expect(screen.queryByTestId('dmap-corner-row')).toBeNull();
  });

  it('shows in the row when the stage has values', () => {
    render(withHighlight(groups));
    const row = screen.getByTestId('dmap-corner-row');
    expect(row.querySelector('[data-testid="dmap-highlight-by"]')).not.toBeNull();
  });
});
