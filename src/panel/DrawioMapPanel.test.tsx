import React, { Profiler } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { locationService, setDataSourceSrv } from '@grafana/runtime';
import {
  createTheme,
  FieldConfig,
  FieldType,
  getDefaultTimeRange,
  LoadingState,
  MappingType,
  PanelProps,
  ThemeContext,
  ThresholdsMode,
  toDataFrame,
} from '@grafana/data';
import { DrawioMapPanel } from './DrawioMapPanel';
import { NEAR_ATTR } from '../interact/useCardState';
import { clearFakeLayout, fakeLayout } from '../render/layoutTestKit';
import { currentAddress, requestOpen } from '../util/popupBus';
import { writeYaml } from '../config/yamlConfig';
import { fnv1a } from '../util/hash';
import { DEFER_ABOVE } from '../stage/useStage';
import { loadSetupProblems } from '../stage/useProblems';
import type { Options } from '../types';
import type { BindingConfig } from '../config/v4';
import { demoConfig } from '../fixtures/demo-config';
import { openedPanelKey } from '../stage/testScene';
import { LEGEND_ACTIVE, LEGEND_HIT, LEGEND_MEMBER } from '../legend/highlight';

/** Count the binds, patch applications and view renders of the panel. */
const work = vi.hoisted(() => ({ applied: [] as unknown[], binds: 0, viewRenders: 0, panelStage: 'dmap-stage' }));
vi.mock('../render/applier', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../render/applier')>();
  return {
    ...actual,
    applyPatches: (...args: Parameters<typeof actual.applyPatches>) => {
      work.applied.push(args[0]);
      return actual.applyPatches(...args);
    },
  };
});
vi.mock('../binding/bind', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../binding/bind')>();
  return {
    ...actual,
    bind: (...args: Parameters<typeof actual.bind>) => {
      work.binds++;
      return actual.bind(...args);
    },
  };
});
vi.mock('../stage/useStage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stage/useStage')>();
  return {
    ...actual,
    useStage: (...args: Parameters<typeof actual.useStage>) => {
      // The ref of the panel stage points to the element with the panel test id.
      if ((args[0].current as HTMLElement | null)?.dataset?.testid === work.panelStage) {
        work.viewRenders++;
      }
      return actual.useStage(...args);
    },
  };
});
vi.mock('@grafana/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@grafana/ui')>()),
  Sparkline: (props: { width: number; height: number }) => (
    <canvas data-testid="grafana-sparkline" width={props.width} height={props.height} />
  ),
  BarGauge: () => <div data-testid="grafana-bar" />,
  // The split editor loads Monaco: a text area takes its place.
  CodeEditor: (props: { value: string; onChange?: (text: string) => void }) => (
    <textarea
      data-testid="code-editor"
      value={props.value}
      onChange={(event) => props.onChange?.(event.target.value)}
    />
  ),
}));

// @grafana/ui reads matchMedia (uPlot) and localStorage (logger) when it loads. Set them before the imports run.
vi.hoisted(() => {
  if (!window.localStorage) {
    const store = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
  }
  window.matchMedia =
    window.matchMedia ?? ((() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never);
});

/** The demo L3 diagram: its cells carry `bind`, `key`, `port`, `at` and `cap` (fixtures/demo/demo-l3.yaml). */
const svg = readFileSync(resolve(__dirname, '../../fixtures/demo/svg/demo-l3.svg'), 'utf8');

/**
 * A frame with one sample every 5 s, the last one now: the demo freshness (3x the cadence) keeps it fresh.
 * `config`: the field config after the overrides, as Grafana gives it to the panel.
 */
const frame = (refId: string, labels: Record<string, string>, values: number[], config: FieldConfig = {}) => {
  const now = Date.now();
  return toDataFrame({
    refId,
    fields: [
      { name: 'Time', type: FieldType.time, values: values.map((_, i) => now - (values.length - 1 - i) * 5000) },
      { name: 'Value', type: FieldType.number, values, labels, config },
    ],
  });
};

// the `up` override of the demo dashboard
const upThresholds = {
  mode: ThresholdsMode.Absolute,
  steps: [
    { value: -Infinity, color: 'red' },
    { value: 1, color: 'green' },
  ],
};

const options: Options = {
  diagram: { xml: '<mxfile/>', svg, hash: fnv1a(svg), updatedAt: '2026-10-17T00:00:00Z' },
  zoom: { mode: 'fit', percent: 100, wheel: false, pan: false },
  linkWidth: { min: 2, max: 10 },
  config: demoConfig,
};

/** The demo config with a change to one class. */
const withClass = (name: string, over: Partial<BindingConfig['classes'][string]>): BindingConfig => ({
  ...demoConfig,
  classes: { ...demoConfig.classes, [name]: { ...demoConfig.classes[name], ...over } },
});

/**
 * The demo series: two WAN links (41 % and 90 % of cap=100M a→b), rtr-a up, LTE down, and the CPU of rtr-b. The
 * other cells have no series: rtr-b has no `up` series, so its status is missing.
 */
function demoSeries() {
  return [
    frame('wan_tx', { job: 'node-isp-a', device: 'pppoe' }, [41e6]),
    frame('wan_rx', { job: 'node-isp-a', device: 'pppoe' }, [10e6]),
    frame('wan_tx', { job: 'node-radio', device: 'dhcp' }, [90e6]),
    frame('wan_rx', { job: 'node-radio', device: 'dhcp' }, [16e6]),
    frame('up', { job: 'node-rtr-a' }, [1], { thresholds: upThresholds }),
    frame('up', { job: 'node-lte' }, [0], { thresholds: upThresholds }),
    frame('cpu', { job: 'node-rtr-b' }, [12, 30, 42]),
  ];
}

function props(over: Partial<PanelProps<Options>> = {}): PanelProps<Options> {
  return {
    id: 1,
    title: 't',
    transparent: false,
    width: 800,
    height: 600,
    options,
    data: { series: demoSeries(), state: LoadingState.Done, timeRange: getDefaultTimeRange() },
    timeRange: getDefaultTimeRange(),
    timeZone: 'browser',
    fieldConfig: {
      defaults: {
        unit: 'bps',
        thresholds: {
          mode: ThresholdsMode.Absolute,
          steps: [
            { value: -Infinity, color: 'green' },
            { value: 60, color: 'yellow' },
            { value: 85, color: 'red' },
          ],
        },
      },
      overrides: [],
    },
    replaceVariables: (s: string) => s,
    renderCounter: 0,
    onOptionsChange: () => {},
    onFieldConfigChange: () => {},
    onChangeTimeRange: () => {},
    eventBus: {
      publish() {},
      subscribe() {
        return { unsubscribe() {} };
      },
      getStream() {
        return {
          subscribe() {
            return { unsubscribe() {} };
          },
        };
      },
      removeAllListeners() {},
      newScopedBus() {
        return this;
      },
    } as never,
    ...over,
  } as PanelProps<Options>;
}

/** Stub the SVG geometry of a chart region: a 180 x 70 box at the origin in a 400 x 200 viewport. */
function stubRegionGeometry(): () => void {
  const ctm = Object.getOwnPropertyDescriptor(SVGElement.prototype, 'getCTM');
  const bbox = Object.getOwnPropertyDescriptor(SVGElement.prototype, 'getBBox');
  Object.defineProperties(SVGElement.prototype, {
    getCTM: { configurable: true, value: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) },
    getBBox: { configurable: true, value: () => ({ x: 0, y: 0, width: 180, height: 70 }) },
  });
  const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 400,
    bottom: 200,
    width: 400,
    height: 200,
    toJSON: () => ({}),
  });
  return () => {
    bounds.mockRestore();
    for (const [name, saved] of [
      ['getCTM', ctm],
      ['getBBox', bbox],
    ] as const) {
      if (saved) {
        Object.defineProperty(SVGElement.prototype, name, saved);
      } else {
        Reflect.deleteProperty(SVGElement.prototype, name);
      }
    }
  };
}

describe('DrawioMapPanel', () => {
  it('shows the Edit bindings button only in the panel editor of this panel', async () => {
    const view = render(<DrawioMapPanel {...props()} />);
    await screen.findByTestId('dmap-panel');
    expect(screen.queryByTestId('dmap-edit-bindings')).toBeNull();
    view.unmount();
    locationService.partial({ editPanel: 2 });
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
    const other = render(<DrawioMapPanel {...props()} />);
    await screen.findByTestId('dmap-panel');
    expect(screen.queryByTestId('dmap-edit-bindings')).toBeNull();
    other.unmount();
    act(() => locationService.partial({ editPanel: 1 }));
    render(<DrawioMapPanel {...props()} />);
    // a visible text title next to the link icon, not an icon with a tooltip only
    const button = await screen.findByTestId('dmap-edit-bindings');
    expect(button.tagName).toBe('BUTTON');
    expect(button.textContent).toBe('Edit bindings');
    expect(screen.getByRole('button', { name: 'Edit bindings' })).toBe(button);
  });

  it('on a panel too narrow for the text, the Edit bindings button shows only its icon', async () => {
    locationService.partial({ editPanel: 1 });
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
    render(<DrawioMapPanel {...props({ width: 120 })} />);
    const button = await screen.findByTestId('dmap-edit-bindings');
    expect(button.textContent).toBe('');
    expect(screen.getByRole('button', { name: 'Edit bindings' })).toBe(button);
  });

  it('pins the problem list and does not open the bindings popup when the problem icon is clicked in edit mode', async () => {
    locationService.partial({ editPanel: 1 });
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
    render(<DrawioMapPanel {...props({ options: { ...options, rules: [{ name: 'old' }] } })} />);
    const icon = await screen.findByTestId('dmap-problem-icon');
    const count = icon.textContent;
    expect(count).toMatch(/^\d+$/);
    fireEvent.click(icon);
    expect(icon.textContent).toBe(count);
    expect(screen.queryByTestId('dmap-bindings-popup')).toBeNull();
    expect(screen.getByTestId('dmap-problem-list')).toBeTruthy();
  });

  it('renders the v4 demo config: a link half takes its colour, a node with no series is grey', async () => {
    const { container } = render(<DrawioMapPanel {...props()} />);
    const half = await waitFor(() => {
      const found = container.querySelector(
        'polyline.dmap-half[data-dmap-half="a2b"][data-dmap-cell="pg-link~isp-a:pppoe->rtr-a:wan1"]'
      );
      expect(found).not.toBeNull();
      return found!;
    });
    expect(half.getAttribute('data-dmap-status')).toBe('ok');
    expect(half.getAttribute('stroke')).toBe(createTheme().visualization.getColorByName('green'));
    // proxy-b: its override selects no series of `up`, so the cell is missing (grey), never a good state
    const proxy = container.querySelector('[data-cell-id="pg-node~proxy-b"]')!;
    expect(proxy.getAttribute('data-dmap-status')).toBe('missing');
    // up = 0 is on the red step of the thresholds: critical
    expect(container.querySelector('[data-cell-id="pg-node~lte"]')!.getAttribute('data-dmap-status')).toBe('critical');
  });

  it('shows version 3 schema errors in panel edit and leaves the diagram unbound', async () => {
    const old = { version: 3, queries: [], patterns: [] } as unknown as Options['config'];
    const view = render(<DrawioMapPanel {...props({ options: { ...options, config: old } })} />);
    const wrapper = await view.findByTestId('dmap-panel');
    expect(wrapper.getAttribute('data-dmap-problems')).toBe('0');
    expect(wrapper.getAttribute('data-dmap-patched')).toBe('0');
    expect(view.container.querySelector('polyline.dmap-half')).toBeNull();
    expect(screen.queryByTestId('dmap-problem-icon')).toBeNull();

    act(() => locationService.partial({ editPanel: 1 }));
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
    await waitFor(() => expect(wrapper.getAttribute('data-dmap-problems')).toBe('4'));
    fireEvent.pointerEnter(screen.getByTestId('dmap-problem-icon'), { pointerType: 'mouse' });
    expect(screen.getByTestId('dmap-problem-tooltip').textContent).toContain('Config setting version is not valid');
  });

  it('uses one grouped missing-attr problem in panel edit and hides it in view mode', async () => {
    const config = withClass('node-up', {
      match: { absent: 'job' },
      status: 'up',
      rows: [{ kind: 'history', query: 'up', label: 'state' }],
      url: '/d/demo?key=${absent}',
    });
    render(<DrawioMapPanel {...props({ options: { ...options, config } })} />);
    // View mode hides the missing-attr setup problem (only data problems from other classes may show)
    const viewIcon = screen.queryByTestId('dmap-problem-icon');
    if (viewIcon) {
      fireEvent.pointerEnter(viewIcon, { pointerType: 'mouse' });
      expect(screen.getByTestId('dmap-problem-tooltip').textContent).not.toContain('no attribute "absent"');
      fireEvent.pointerLeave(viewIcon, { pointerType: 'mouse' });
    }

    act(() => locationService.partial({ editPanel: 1 }));
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
    // the setup problems come with their lazy chunk, after the data problems
    const icon = await screen.findByTestId('dmap-problem-icon');
    await waitFor(() => {
      fireEvent.pointerEnter(icon, { pointerType: 'mouse' });
      const lines = Array.from(screen.getByTestId('dmap-problem-tooltip').children).map((line) => line.textContent);
      expect(lines.filter((line) => line!.includes('no attribute "absent"'))).toHaveLength(1);
    });
  });

  it('attaches only the chart regions of the classes and keeps a query error inside its region', async () => {
    const restore = stubRegionGeometry();
    try {
      const config: BindingConfig = {
        version: 4,
        freshness: '3x',
        classes: { trend: { match: { key: 'device' }, chart: { kind: 'history', label: 'CPU chart', query: 'cpu' } } },
        overrides: {},
      };
      const small =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><g data-cell-id="chart" data-meta-bind="trend" data-meta-key="c1"><rect width="180" height="70"/></g><g data-cell-id="ordinary"><rect x="200" width="40" height="30"/><text>Ordinary device</text></g></svg>';
      const p = props();
      const { container, unmount } = render(
        <DrawioMapPanel
          {...p}
          options={{ ...options, config, diagram: { xml: '', svg: small, hash: 'explicit-chart', updatedAt: '' } }}
          data={{
            ...p.data,
            series: [],
            state: LoadingState.Error,
            errors: [{ refId: 'cpu', message: 'private datasource failure' }],
          }}
        />
      );
      await waitFor(() => expect(screen.getByTestId('dmap-chart').textContent).toContain('Query failed'));
      expect(container.querySelectorAll('[data-dmap-chart]')).toHaveLength(1);
      expect(container.querySelector('[data-dmap-chart="ordinary"]')).toBeNull();
      expect(container.querySelector('[data-cell-id="ordinary"] text')?.textContent).toBe('Ordinary device');
      expect(container.textContent).not.toContain('private datasource failure');
      unmount();
    } finally {
      restore();
    }
  });

  it('shows a viewer empty state in view mode and author instructions in panel edit', () => {
    const { getByTestId } = render(<DrawioMapPanel {...props({ options: { ...options, diagram: undefined } })} />);
    expect(getByTestId('dmap-empty').textContent).toBe('This panel has no diagram.');
    act(() => locationService.partial({ editPanel: 1 }));
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
    expect(getByTestId('dmap-empty').textContent).toBe(
      'No diagram. Edit the panel and open the draw.io editor or import a .drawio file.'
    );
  });

  it('ignores an editorUrl value that an older version saved', async () => {
    const legacy = { ...options, editorUrl: 'http://localhost:8080' } as Options;
    const { findByTestId } = render(<DrawioMapPanel {...props({ options: legacy })} />);
    expect(await findByTestId('dmap-panel')).toBeTruthy();
  });

  it('ignores the saved rules of version 1 and keeps the v4 bindings and problem count in panel edit', async () => {
    // with the setup chunk loaded, panel edit builds every problem in the render
    await loadSetupProblems();
    locationService.partial({ editPanel: 1 });
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
    const p = props();
    const { container, rerender, findByTestId } = render(<DrawioMapPanel {...p} />);
    const wrapper = await findByTestId('dmap-panel');
    await waitFor(() => expect(container.querySelector('polyline.dmap-half')).not.toBeNull());
    const before = Number(wrapper.getAttribute('data-dmap-problems'));
    const saved = { ...options, rules: [{ name: 'links', select: { kind: 'link' } }, { name: 'old' }] };
    rerender(<DrawioMapPanel {...p} options={saved} />);
    expect(Number(wrapper.getAttribute('data-dmap-problems'))).toBe(before);
    // the config still binds the links
    expect(container.querySelector('polyline.dmap-half')).not.toBeNull();
  });

  it('mounts the svg, binds and draws overlay halves', async () => {
    const { container, findByTestId } = render(<DrawioMapPanel {...props()} />);
    const wrapper = await findByTestId('dmap-panel');
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(container.querySelectorAll('svg g[data-cell-id]').length).toBe(100);
    expect(wrapper.getAttribute('data-dmap-cells')).toBe('100');
    const a2b = container.querySelector(
      'polyline.dmap-half[data-dmap-half="a2b"][data-dmap-cell="pg-link~isp-a:pppoe->rtr-a:wan1"]'
    )!;
    expect(a2b.getAttribute('data-dmap-step')).toBe('0');
    const red = container.querySelector(
      'polyline.dmap-half[data-dmap-half="a2b"][data-dmap-cell="pg-link~radio:dhcp->rtr-a:wan2"]'
    )!;
    expect(red.getAttribute('data-dmap-step')).toBe('2');
    const lte = container.querySelector(
      'polyline.dmap-half[data-dmap-half="a2b"][data-dmap-cell="pg-link~lte:static->rtr-a:wan3"]'
    );
    expect(lte).toBeNull(); // the offline LTE link has no binding
    expect(container.querySelector('[data-cell-id="pg-node~lte"]')!.getAttribute('data-dmap-status')).toBe('critical');
    expect(container.querySelector('[data-cell-id="pg-node~rtr-a"]')!.getAttribute('data-dmap-status')).toBe('normal');
    expect(container.querySelector('svg')!.getAttribute('width')).toBe('100%');
  });

  it('sets the svg root color-scheme from the Grafana theme, not from the OS preference', () => {
    // draw.io writes color-scheme: light dark on the root, so light-dark() colours follow the OS.
    const themed = (mode: 'dark' | 'light') => (
      <ThemeContext.Provider value={createTheme({ colors: { mode } })}>
        <DrawioMapPanel {...props()} />
      </ThemeContext.Provider>
    );
    const { container, rerender } = render(themed('dark'));
    const root = container.querySelector('svg') as SVGSVGElement;
    expect(root.style.colorScheme).toBe('dark');
    rerender(themed('light'));
    expect(root.style.colorScheme).toBe('light');
  });

  it('zooms on the wheel with a non-passive listener when wheel zoom is on', async () => {
    const { findByTestId, container } = render(
      <DrawioMapPanel {...props({ options: { ...options, zoom: { ...options.zoom, wheel: true } } })} />
    );
    const wrapper = await findByTestId('dmap-panel');
    const svgEl = container.querySelector('svg')!;
    await waitFor(() => expect(svgEl.getAttribute('width')).toBe('100%'));
    const before = svgEl.getAttribute('viewBox');
    const ev = new WheelEvent('wheel', { deltaY: -100, clientX: 0, clientY: 0, bubbles: true, cancelable: true });
    wrapper.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(svgEl.getAttribute('viewBox')).not.toBe(before));
  });

  it('contains no draw.io runtime', () => {
    const { container } = render(<DrawioMapPanel {...props()} />);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
  });
});

describe('DrawioMapPanel hover card', () => {
  const linkId = 'pg-link~isp-a:pppoe->rtr-a:wan1';
  async function setup(p = props()) {
    const r = render(<DrawioMapPanel {...p} />);
    await waitFor(() => expect(r.container.querySelector('polyline.dmap-half')).not.toBeNull());
    const half = (cell: string) =>
      r.container.querySelector(`polyline.dmap-half[data-dmap-half="a2b"][data-dmap-cell="${cell}"]`)!;
    const cell = (id: string) => r.container.querySelector(`[data-cell-id="${id}"]`)!;
    return { ...r, half, cell, wrapper: screen.getByTestId('dmap-panel') };
  }
  const card = () => screen.queryByTestId('dmap-card');

  describe('hover cost', () => {
    it('a hover over two cells in turn does not bind or patch the diagram again', async () => {
      const { half, cell, unmount } = await setup();
      fireEvent.pointerMove(half(linkId), { pointerType: 'mouse', clientX: 10, clientY: 10 });
      await screen.findByRole('tooltip');
      await act(async () => {
        await new Promise((done) => setTimeout(done, 50));
      });
      const binds = work.binds;
      const applied = work.applied.length;
      fireEvent.pointerMove(cell('pg-node~rtr-b'), { pointerType: 'mouse', clientX: 60, clientY: 10 });
      await waitFor(() => expect(screen.getByRole('tooltip').getAttribute('aria-label')).toContain('rtr-b'));
      fireEvent.pointerMove(half(linkId), { pointerType: 'mouse', clientX: 10, clientY: 10 });
      await waitFor(() => expect(screen.getByRole('tooltip').getAttribute('aria-label')).toContain('ISP A'));
      expect(work.binds).toBe(binds);
      expect(work.applied.length).toBe(applied);
      unmount();
    });

    it('a hover switch between cells renders the card only, not the panel view', async () => {
      let commits = 0;
      const r = render(
        <Profiler id="panel" onRender={() => commits++}>
          <DrawioMapPanel {...props()} />
        </Profiler>
      );
      await waitFor(() => expect(r.container.querySelector('polyline.dmap-half')).not.toBeNull());
      const half = r.container.querySelector(`polyline.dmap-half[data-dmap-half="a2b"][data-dmap-cell="${linkId}"]`)!;
      const node = r.container.querySelector('[data-cell-id="pg-node~rtr-b"]')!;
      fireEvent.pointerMove(half, { pointerType: 'mouse', clientX: 10, clientY: 10 });
      await screen.findByRole('tooltip');
      await act(async () => {
        await new Promise((done) => setTimeout(done, 50));
      });
      const renders = work.viewRenders;
      commits = 0;
      const shown = screen.getByTestId('dmap-card');
      const switches = 10;
      for (let i = 0; i < switches; i++) {
        const [target, label] = i % 2 === 0 ? [node, 'rtr-b'] : [half, 'ISP A'];
        fireEvent.pointerMove(target, { pointerType: 'mouse', clientX: 10 + i, clientY: 10 });
        await waitFor(() => expect(screen.getByRole('tooltip').getAttribute('aria-label')).toContain(label));
      }
      await act(async () => {
        await new Promise((done) => setTimeout(done, 50));
      });
      // before the card host, each switch rendered the view once (10 here)
      expect(work.viewRenders - renders).toBe(0);
      // each switch commits the card twice: the texts, then the charts in a transition
      expect(commits).toBeLessThanOrEqual(2 * switches);
      // the card stays mounted: the next cell updates its content
      expect(screen.getByTestId('dmap-card')).toBe(shown);
      r.unmount();
    });

    it('pointer moves inside one cell render the panel at most once', async () => {
      const { half, unmount } = await setup();
      fireEvent.pointerMove(half(linkId), { pointerType: 'mouse', clientX: 10, clientY: 10 });
      await screen.findByRole('tooltip');
      const renders = work.viewRenders;
      const shown = screen.getByTestId('dmap-card');
      for (let i = 0; i < 20; i++) {
        fireEvent.pointerMove(half(linkId), { pointerType: 'mouse', clientX: 10 + i, clientY: 10 + i });
      }
      expect(work.viewRenders - renders).toBeLessThanOrEqual(1);
      expect(screen.getByTestId('dmap-card')).toBe(shown);
      unmount();
    });
  });

  it('renders no card and no canvas value labels or sparklines until the pointer is on a cell', async () => {
    const { container } = await setup();
    expect(card()).toBeNull();
    expect(container.querySelector('.dmap-label, .dmap-spark')).toBeNull();
  });

  it('hover shows a card with both directions; leaving the panel hides it', async () => {
    const { half, wrapper } = await setup();
    fireEvent.pointerMove(half(linkId), { pointerType: 'mouse', clientX: 50, clientY: 40 });
    const c = await screen.findByRole('tooltip');
    expect(c.textContent).toContain('Traffic');
    // the updown row: the up and down values; the test frames have no unit
    expect(c.textContent).toContain('↑ 41000000');
    expect(c.textContent).toContain('↓ 10000000');
    expect(c.getAttribute('aria-label')).toBe('ISP A pppoe ↔ rtr-a wan1');
    expect(c.getAttribute('data-pinned')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    fireEvent.pointerLeave(wrapper, { pointerType: 'mouse' });
    expect(card()).toBeNull();
  });

  it('leaving the panel hides the hover card also without a pointerout (the cell under the pointer was redrawn)', async () => {
    const { half, wrapper } = await setup();
    fireEvent.pointerMove(half(linkId), { pointerType: 'mouse', clientX: 50, clientY: 40 });
    await screen.findByRole('tooltip');
    // Chrome sends no pointerout from a removed element; only the native pointerleave of the panel comes
    act(() => {
      wrapper.dispatchEvent(new Event('pointerleave'));
    });
    expect(card()).toBeNull();
  });

  it('click pins the card as a dialog with a close button and the footer link of the class URL', async () => {
    const { half } = await setup();
    fireEvent.click(half(linkId), { clientX: 50, clientY: 40 });
    const dialog = await screen.findByRole('dialog', { name: 'ISP A pppoe ↔ rtr-a wan1' });
    expect(document.activeElement).toBe(dialog);
    const rows = screen.getAllByTestId('dmap-card-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Traffic');
    // the urlTitle of the class names the footer link; a small link button with an external icon
    const footer = screen.getByRole('link', { name: 'Traffic of node-isp-a:pppoe' });
    expect(footer.getAttribute('href')).toBe('/d/drawiomap-demo?var-job=node-isp-a&var-device=pppoe');
    expect(footer.getAttribute('target')).toBe('_blank');
    expect(footer.getAttribute('data-testid')).toBe('dmap-card-link');
    // the external-link icon: Icon renders no svg in jsdom, the e2e test checks it
    const close = screen.getByRole('button', { name: 'Close' });
    close.focus();
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    expect(card()).toBeNull();
  });

  it('a click and an Esc in the pinned problem list leave a pinned card alone', async () => {
    const p = props();
    const { half } = await setup(p);
    fireEvent.click(half(linkId), { clientX: 50, clientY: 40 });
    expect((await screen.findByRole('dialog')).getAttribute('aria-label')).toBe('ISP A pppoe ↔ rtr-a wan1');
    fireEvent.click(screen.getByTestId('dmap-problem-icon'));
    const list = screen.getByTestId('dmap-problem-list');
    // a press on the list box and a click in it: the card stays, the list stays
    fireEvent.pointerDown(list);
    fireEvent.click(list.querySelector('[role="dialog"]')!);
    fireEvent.scroll(list);
    expect(card()).not.toBeNull();
    expect(screen.queryByTestId('dmap-problem-list')).not.toBeNull();
    // the first Esc closes the list only
    fireEvent.keyDown(list.querySelector('[role="dialog"]')!, { key: 'Escape' });
    expect(screen.queryByTestId('dmap-problem-list')).toBeNull();
    expect(card()).not.toBeNull();
  });

  it('a pinned card ignores hover, Esc closes it', async () => {
    const { half } = await setup();
    fireEvent.click(half(linkId), { clientX: 50, clientY: 40 });
    await screen.findByRole('dialog');
    fireEvent.pointerMove(half('pg-link~radio:dhcp->rtr-a:wan2'), { pointerType: 'mouse' });
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('ISP A pppoe ↔ rtr-a wan1');
    const grafana = vi.fn();
    document.addEventListener('keydown', grafana);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    document.removeEventListener('keydown', grafana);
    expect(card()).toBeNull();
    // Grafana does not see this Esc (it would leave the panel view)
    expect(grafana).not.toHaveBeenCalled();
  });

  it('a click on another cell moves the pin; a click on empty space or outside the panel closes it', async () => {
    const { half, wrapper } = await setup();
    fireEvent.click(half(linkId));
    await screen.findByRole('dialog');
    fireEvent.click(half('pg-link~radio:dhcp->rtr-a:wan2'));
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Radio bridge dhcp ↔ rtr-a wan2');
    // a click inside the card keeps it
    fireEvent.click(screen.getAllByTestId('dmap-card-row')[0]);
    expect(card()).not.toBeNull();
    fireEvent.click(wrapper.querySelector('svg')!);
    expect(card()).toBeNull();
    fireEvent.click(half(linkId));
    await screen.findByRole('dialog');
    fireEvent.pointerDown(document.body);
    expect(card()).toBeNull();
  });

  it('touch: a moving finger opens nothing, a tap pins the card', async () => {
    const { half } = await setup();
    fireEvent.pointerMove(half(linkId), { pointerType: 'touch' });
    expect(card()).toBeNull();
    fireEvent.pointerDown(half(linkId), { pointerType: 'touch' });
    fireEvent.click(half(linkId));
    expect((await screen.findByRole('dialog')).getAttribute('data-pinned')).toBe('true');
  });

  it('a device without hover opens the card only on a tap', async () => {
    const mm = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q === '(hover: none)',
      addEventListener() {},
      removeEventListener() {},
    })) as never;
    try {
      const { half } = await setup();
      fireEvent.pointerMove(half(linkId), { pointerType: 'mouse' });
      expect(card()).toBeNull();
      fireEvent.click(half(linkId));
      await screen.findByRole('dialog');
    } finally {
      window.matchMedia = mm;
    }
  });

  it('with wheel zoom on, the wheel scrolls the card and does not zoom', async () => {
    const { half, wrapper } = await setup(props({ options: { ...options, zoom: { ...options.zoom, wheel: true } } }));
    fireEvent.click(half(linkId));
    const dialog = await screen.findByRole('dialog');
    const ev = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
    dialog.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    const outside = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
    wrapper.querySelector('svg')!.dispatchEvent(outside);
    expect(outside.defaultPrevented).toBe(true);
  });

  it('keyboard: Enter on a focused cell pins its card, Esc closes it and gives the focus back', async () => {
    const { cell } = await setup();
    const node = cell('pg-node~rtr-b') as SVGGElement;
    expect(node.getAttribute('tabindex')).toBe('0');
    node.focus();
    fireEvent.keyDown(node, { key: 'Enter' });
    const dialog = await screen.findByRole('dialog');
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(node);
  });

  it('closes a pinned card when its cell loses the patch, and hover works again', async () => {
    const p = props();
    const { cell, half, rerender } = await setup(p);
    fireEvent.click(cell('pg-node~rtr-b'));
    await screen.findByRole('dialog');
    // a version 3 config binds nothing: no cell has a patch now
    const old = { version: 3 } as unknown as Options['config'];
    rerender(<DrawioMapPanel {...p} options={{ ...options, config: old }} />);
    expect(card()).toBeNull();
    rerender(<DrawioMapPanel {...p} />);
    await waitFor(() => expect(half(linkId)).not.toBeNull());
    fireEvent.pointerMove(half(linkId), { pointerType: 'mouse' });
    expect(await screen.findByRole('tooltip')).toBeTruthy();
  });

  it('leaving the panel keeps a pinned card', async () => {
    const { half, wrapper } = await setup();
    fireEvent.click(half(linkId));
    await screen.findByRole('dialog');
    act(() => {
      wrapper.dispatchEvent(new Event('pointerleave'));
    });
    expect(card()!.getAttribute('data-pinned')).toBe('true');
  });

  it('a new diagram closes a hover card, also when the cell is still there', async () => {
    const p = props();
    const { half, rerender } = await setup(p);
    fireEvent.pointerMove(half(linkId), { pointerType: 'mouse' });
    await screen.findByRole('tooltip');
    const diagram = { ...options.diagram!, hash: 'another-diagram' };
    rerender(<DrawioMapPanel {...p} options={{ ...options, diagram }} />);
    expect(card()).toBeNull();
  });

  it('new bindings that leave the hovered cell with no patch close its card', async () => {
    const p = props();
    const { half, rerender } = await setup(p);
    fireEvent.pointerMove(half(linkId), { pointerType: 'mouse' });
    await screen.findByRole('tooltip');
    rerender(<DrawioMapPanel {...p} options={{ ...options, config: undefined }} />);
    expect(card()).toBeNull();
    // the state went too: the same cell opens its card again with the bindings back
    rerender(<DrawioMapPanel {...p} />);
    expect(card()).toBeNull();
    fireEvent.pointerMove(half(linkId), { pointerType: 'mouse', clientX: 5, clientY: 5 });
    expect(await screen.findByRole('tooltip')).toBeTruthy();
  });

  it('Esc closes a hover card', async () => {
    const { half } = await setup();
    fireEvent.pointerMove(half(linkId), { pointerType: 'mouse' });
    await screen.findByRole('tooltip');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(card()).toBeNull();
  });

  it('a new diagram closes a pinned card, also when the cell is still there', async () => {
    const p = props();
    const { half, rerender } = await setup(p);
    fireEvent.click(half(linkId));
    await screen.findByRole('dialog');
    const diagram = { ...options.diagram!, hash: 'another-diagram' };
    rerender(<DrawioMapPanel {...p} options={{ ...options, diagram }} />);
    expect(card()).toBeNull();
  });

  it('a pinned card stays open through a data refresh and shows the new value', async () => {
    const p = props();
    const { cell, rerender } = await setup(p);
    fireEvent.click(cell('pg-node~rtr-b'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('42%');
    const series = p.data.series.map((f) =>
      f.refId === 'cpu' ? frame('cpu', { job: 'node-rtr-b' }, [12, 30, 55]) : f
    );
    rerender(
      <DrawioMapPanel {...p} renderCounter={1} data={{ ...p.data, series, timeRange: getDefaultTimeRange() }} />
    );
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('55%'));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(card()!.getAttribute('data-pinned')).toBe('true');
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe(dialog.getAttribute('aria-label'));
  });

  it('a pinned card shows the Grafana data links of the field after the class URL', async () => {
    const p = props();
    const series = p.data.series.map((f) => {
      if (f.refId === 'wan_tx' && f.fields[1].labels?.device === 'pppoe') {
        const field = f.fields[1];
        field.getLinks = () => [
          { title: 'Interface details', href: '/d/iface?var-device=pppoe', target: '_blank', origin: field },
        ];
      }
      return f;
    });
    const { half } = await setup(props({ data: { ...p.data, series } }));
    fireEvent.click(half(linkId));
    await screen.findByRole('dialog');
    const links = screen.getAllByTestId('dmap-card-link');
    expect(links.map((l) => l.textContent)).toEqual(['Traffic of node-isp-a:pppoe', 'Interface details']);
    expect(links[1].getAttribute('href')).toBe('/d/iface?var-device=pppoe');
  });

  it('a link with no url, rows or status opens a card when its field has data links', async () => {
    const { url: _url, urlTitle: _title, ...wan } = demoConfig.classes.wan;
    const config: BindingConfig = { ...demoConfig, classes: { ...demoConfig.classes, wan: { ...wan, rows: [] } } };
    const p = props({ options: { ...options, config } });
    const interactive = (container: HTMLElement) =>
      container.querySelector(`[data-cell-id="${linkId}"]`)!.hasAttribute('data-dmap-interactive');
    const plain = await setup(p);
    await waitFor(() => expect(interactive(plain.container)).toBe(false));
    plain.unmount();
    const links = [{ title: 'Interface details', url: '/d/iface?var-device=pppoe' }];
    const series = demoSeries().map((f) => {
      if (f.refId === 'wan_tx' && f.fields[1].labels?.device === 'pppoe') {
        const field = f.fields[1];
        field.config = { ...field.config, links };
        field.getLinks = () => [{ title: links[0].title, href: links[0].url, target: '_blank', origin: field }];
      }
      return f;
    });
    const { container, half } = await setup(props({ ...p, data: { ...p.data, series } }));
    await waitFor(() => expect(interactive(container)).toBe(true));
    fireEvent.click(half(linkId));
    await screen.findByRole('dialog');
    expect(screen.getByRole('link', { name: 'Interface details' }).getAttribute('href')).toBe(
      '/d/iface?var-device=pppoe'
    );
  });

  it('the urlTitle of the class names the footer link', async () => {
    const config = withClass('wan', { urlTitle: 'Port ${port}' });
    const { half } = await setup(props({ options: { ...options, config } }));
    fireEvent.click(half(linkId));
    await screen.findByRole('dialog');
    expect(screen.getByRole('link', { name: 'Port pppoe' }).getAttribute('href')).toBe(
      '/d/drawiomap-demo?var-job=node-isp-a&var-device=pppoe'
    );
  });

  it('each row has its head line and below it a sparkline at the full row width', async () => {
    const { cell } = await setup();
    fireEvent.click(cell('pg-node~rtr-b'));
    await screen.findByRole('dialog');
    // the status row (the node has a missing status) comes first; the CPU row follows
    const rows = screen.getAllByTestId('dmap-card-row');
    expect(rows[0].textContent).toContain('missing');
    const row = rows.find((r) => r.textContent?.includes('CPU'))!;
    const [head, spark] = Array.from(row.children);
    expect(head.textContent).toContain('CPU');
    expect(head.textContent).toContain('42%');
    expect(spark.getAttribute('data-testid')).toBe('dmap-card-spark');
    expect(getComputedStyle(spark).width).toBe('100%');
    expect(getComputedStyle(spark).display).toBe('block');
    const plot = spark.querySelector('[data-testid="grafana-sparkline"]')!;
    expect(plot.getAttribute('width')).toBe('264');
    expect(plot.getAttribute('height')).toBe('40');
    expect(spark.querySelector('polyline')).toBeNull();
  });

  it('a narrow panel shows the card as a sheet fixed to the bottom of the viewport, outside the panel', async () => {
    const { half, wrapper } = await setup(props({ width: 400, height: 2000 }));
    fireEvent.click(half(linkId));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.getAttribute('data-sheet')).toBe('true');
    // a portal: a CSS transform of the Grafana grid item does not move a fixed element in document.body
    expect(wrapper.contains(dialog)).toBe(false);
    expect(dialog.parentElement!.parentElement).toBe(document.body);
    const style = getComputedStyle(dialog);
    expect(style.position).toBe('fixed');
    expect(style.bottom).toBe('0px');
    // getComputedStyle resolves 60vh to px, as browsers do (jsdom 26 kept the unit)
    expect(style.maxHeight).toBe(`${(window.innerHeight * 60) / 100}px`);
    expect(style.overflowY).toBe('auto');
    expect(Number(style.zIndex)).toBeGreaterThanOrEqual(createTheme().zIndex.modal);
    // a tap inside the sheet keeps it; a click on its row does not close it
    fireEvent.pointerDown(dialog);
    fireEvent.click(screen.getAllByTestId('dmap-card-row')[0]);
    expect(card()).not.toBeNull();
    // a tap outside the panel and the sheet closes it
    fireEvent.pointerDown(document.body);
    expect(card()).toBeNull();
  });

  it('Esc and the close button close the sheet', async () => {
    const { half } = await setup(props({ width: 400 }));
    fireEvent.click(half(linkId));
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
    expect(card()).toBeNull();
    fireEvent.click(half(linkId));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(card()).toBeNull();
  });

  it('a node card shows the rows of its class with their unit and sparkline, and the drilldown as a link', async () => {
    const { cell } = await setup();
    fireEvent.click(cell('pg-node~rtr-b'));
    const dialog = await screen.findByRole('dialog');
    const rows = screen.getAllByTestId('dmap-card-row');
    // the status row first (the node has no `up` series), then the rows of router-cpu; the drilldown is a link
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('missing'),
      expect.stringContaining('CPU'),
      expect.stringContaining('state'),
      expect.stringContaining('load 1m'),
      expect.stringContaining('Three lines'),
      expect.stringContaining('Nine lines'),
    ]);
    expect(rows[1].textContent).toContain('42%');
    expect(dialog.querySelectorAll('[data-testid="grafana-sparkline"]')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'CPU details' }).getAttribute('href')).toBe(
      '/d/drawiomap-demo?var-job=node-rtr-b&var-metric=cpu'
    );
    expect(screen.getByRole('link', { name: 'Host node-rtr-b' }).getAttribute('href')).toBe(
      '/d/drawiomap-demo?var-job=node-rtr-b'
    );
  });

  it('a click on the node icon opens the card of the node', async () => {
    const { cell } = await setup();
    fireEvent.click(cell('pg-icon~rtr-b').querySelector('ellipse, path')!);
    expect((await screen.findByRole('dialog')).textContent).toContain('CPU');
  });
});

describe('DrawioMapPanel live zoom', () => {
  const linkId = 'pg-link~isp-a:pppoe->rtr-a:wan1';
  async function setup(p = props()) {
    const r = render(<DrawioMapPanel {...p} />);
    await waitFor(() => expect(r.container.querySelector('polyline.dmap-half')).not.toBeNull());
    const svgEl = r.container.querySelector('svg')!;
    await waitFor(() => expect(svgEl.getAttribute('width')).toBe('100%'));
    const half = (cell: string) =>
      r.container.querySelector(`polyline.dmap-half[data-dmap-half="a2b"][data-dmap-cell="${cell}"]`)!;
    return { ...r, svgEl, half, base: svgEl.getAttribute('viewBox'), wrapper: screen.getByTestId('dmap-panel') };
  }
  const reset = () => screen.queryByRole('button', { name: 'Reset zoom' });
  const wheel = (el: Element, init: WheelEventInit) => {
    const ev = new WheelEvent('wheel', { clientX: 0, clientY: 0, bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(ev);
    return ev;
  };

  it('a fitted diagram goes to the top by default, to the centre with Align: center', async () => {
    const { svgEl, rerender } = await setup();
    expect(svgEl.getAttribute('preserveAspectRatio')).toBe('xMidYMin meet');
    const p = props({ options: { ...options, zoom: { ...options.zoom, align: 'center' } } });
    rerender(<DrawioMapPanel {...p} />);
    await waitFor(() => expect(svgEl.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet'));
  });

  describe('Minimum scale', () => {
    // the sheet is 1178 x 682; the 800 x 600 panel fits it at about 0.68
    const minScale = (mode: 'fit' | 'fit-width', scale = 1.3) =>
      props({ options: { ...options, zoom: { ...options.zoom, mode, minScale: scale } } });
    async function mount(p: PanelProps<Options>) {
      const r = render(<DrawioMapPanel {...p} />);
      await waitFor(() => expect(r.container.querySelector('polyline.dmap-half')).not.toBeNull());
      const svgEl = r.container.querySelector('svg')!;
      const stage = screen.getByTestId('dmap-stage');
      return { ...r, svgEl, stage, wrapper: screen.getByTestId('dmap-panel') };
    }

    it('fit: the diagram does not shrink below the minimum scale; the stage scrolls', async () => {
      const { svgEl, stage } = await mount(minScale('fit'));
      await waitFor(() => expect(svgEl.getAttribute('width')).toBe('1531.4px'));
      expect(svgEl.getAttribute('height')).toBe('886.6px');
      expect(svgEl.getAttribute('viewBox')).toBe('0 0 1178 682');
      expect(stage.style.overflow).toBe('auto');
      // the problem icon floats above the scroll container
      expect(stage.contains(screen.queryByTestId('dmap-problem-icon'))).toBe(false);
    });

    it('fit-width: the height is the sheet height times the minimum scale', async () => {
      const { svgEl, stage } = await mount(minScale('fit-width'));
      await waitFor(() => expect(svgEl.getAttribute('width')).toBe('1531.4px'));
      expect(svgEl.getAttribute('height')).toBe('886.6px');
      expect(stage.style.overflow).toBe('auto');
    });

    it('a minimum scale below the fit scale keeps the fit layout', async () => {
      const { svgEl, stage } = await mount(minScale('fit', 0.5));
      await waitFor(() => expect(svgEl.getAttribute('width')).toBe('100%'));
      expect(stage.style.overflow).toBe('hidden');
    });

    it('at the configured view the plain wheel scrolls the stage; a live zoom keeps the svg size', async () => {
      const { svgEl, wrapper } = await mount(minScale('fit'));
      await waitFor(() => expect(svgEl.getAttribute('width')).toBe('1531.4px'));
      expect(wheel(wrapper, { deltaY: 100 }).defaultPrevented).toBe(false);
      expect(reset()).toBeNull();
      wheel(wrapper, { deltaY: -10, ctrlKey: true });
      await screen.findByRole('button', { name: 'Reset zoom' });
      expect(svgEl.getAttribute('viewBox')).not.toBe('0 0 1178 682');
      expect(svgEl.getAttribute('width')).toBe('1531.4px');
      expect(svgEl.getAttribute('height')).toBe('886.6px');
    });

    it('the reset button restores the configured view and scrolls the stage to the top left', async () => {
      const { svgEl, stage, wrapper } = await mount(minScale('fit'));
      await waitFor(() => expect(svgEl.getAttribute('width')).toBe('1531.4px'));
      stage.scrollTop = 120;
      stage.scrollLeft = 80;
      wheel(wrapper, { deltaY: -10, ctrlKey: true });
      fireEvent.click(await screen.findByRole('button', { name: 'Reset zoom' }));
      await waitFor(() => expect(svgEl.getAttribute('viewBox')).toBe('0 0 1178 682'));
      expect(reset()).toBeNull();
      expect(stage.scrollTop).toBe(0);
      expect(stage.scrollLeft).toBe(0);
    });
  });

  it('Ctrl+wheel (a trackpad pinch) zooms with Wheel zoom off; the plain wheel does not', async () => {
    const { wrapper, svgEl, base } = await setup();
    expect(wheel(wrapper, { deltaY: -100 }).defaultPrevented).toBe(false);
    expect(svgEl.getAttribute('viewBox')).toBe(base);
    expect(wheel(wrapper, { deltaY: -10, ctrlKey: true }).defaultPrevented).toBe(true);
    await waitFor(() => expect(svgEl.getAttribute('viewBox')).not.toBe(base));
  });

  it('the reset button shows only when the view differs from the configured zoom; a click restores it', async () => {
    const { wrapper, svgEl, base } = await setup();
    expect(reset()).toBeNull();
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    const btn = await screen.findByRole('button', { name: 'Reset zoom' });
    fireEvent.click(btn);
    await waitFor(() => expect(svgEl.getAttribute('viewBox')).toBe(base));
    expect(reset()).toBeNull();
    // the click on the button does not pin a card
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Zoom in and Zoom out buttons work from the initial view with Wheel zoom off, reverse cleanly, and can be hidden', async () => {
    const { wrapper, svgEl, base, rerender } = await setup();
    const zoomIn = screen.getByRole('button', { name: 'Zoom in' });
    const zoomOut = screen.getByRole('button', { name: 'Zoom out' });
    expect(reset()).toBeNull();
    // zoom in by 5%
    fireEvent.click(zoomIn);
    await screen.findByRole('button', { name: 'Reset zoom' });
    const baseW = Number(base!.split(' ')[2]);
    const zoomedW = Number(svgEl.getAttribute('viewBox')!.split(' ')[2]);
    expect(zoomedW).toBeCloseTo(baseW / 1.05, 4);
    expect(screen.queryByRole('dialog')).toBeNull();
    // zoom out once returns cleanly to the configured view and hides Reset zoom
    fireEvent.click(zoomOut);
    await waitFor(() => expect(reset()).toBeNull());
    expect(svgEl.getAttribute('viewBox')).toBe(base);
    // Zoom buttons option off hides +/− while Ctrl+wheel still shows Reset zoom alone in the group
    rerender(<DrawioMapPanel {...props({ options: { ...options, zoom: { ...options.zoom, controls: false } } })} />);
    expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zoom out' })).toBeNull();
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    const resetBtn = await screen.findByRole('button', { name: 'Reset zoom' });
    expect(screen.getByTestId('dmap-zoom-controls').contains(resetBtn)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zoom out' })).toBeNull();
    fireEvent.click(resetBtn);
    await waitFor(() => expect(reset()).toBeNull());
    expect(svgEl.getAttribute('viewBox')).toBe(base);
  });

  // a saved rule of version 1 gives the problem icon in panel edit
  const withWarning = (legend?: Options['legend']) =>
    props({ options: { ...options, ...(legend ? { legend } : {}), rules: [{ name: 'old' }] } });

  // Grafana puts its panel menu button in the top-right corner of a panel without a title.
  it('the reset button and the problem icon stack in the top-left corner: the button first, then the icon', async () => {
    const { wrapper } = await setup(withWarning());
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    const btn = await screen.findByRole('button', { name: 'Reset zoom' });
    const corner = screen.getByTestId('dmap-corner');
    const icon = screen.getByTestId('dmap-problem-icon');
    expect(corner.contains(btn)).toBe(true);
    expect(corner.contains(icon)).toBe(true);
    expect(btn.compareDocumentPosition(icon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(corner.style.left).toBe('4px');
    expect(corner.style.right).toBe('');
  });

  it.each([null, 1])('keeps reset before the problem icon when editPanel is %s', async (editPanel) => {
    locationService.partial({ editPanel });
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
    const view = await setup(withWarning());
    wheel(view.wrapper, { deltaY: -10, ctrlKey: true });
    const resetButton = await screen.findByRole('button', { name: 'Reset zoom' });
    const icon = screen.getByTestId('dmap-problem-icon');
    expect(icon.tagName).toBe('BUTTON');
    expect(resetButton.compareDocumentPosition(icon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // in panel edit the "Edit bindings" button comes last in the row
    const edit = screen.queryByTestId('dmap-edit-bindings');
    expect(!!edit).toBe(editPanel === 1);
    if (edit) {
      expect(icon.compareDocumentPosition(edit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('a corner row that wraps to two lines pushes the top-left legend below its drawn height', async () => {
    // jsdom has no layout: the row says it is 68 px high (two lines), and the observer reports at once
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.testid === 'dmap-corner-row' ? 68 : 0;
      },
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly cb: () => void) {}
        observe() {
          this.cb();
        }
        disconnect() {}
      }
    );
    onTestFinished(() => {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
      vi.unstubAllGlobals();
    });
    const { wrapper } = await setup(withWarning({ show: true, corner: 'top-left' }));
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    await screen.findByRole('button', { name: 'Reset zoom' });
    // the top of the row, the 68 px row and a 4 px gap
    const rowTop = parseFloat(screen.getByTestId('dmap-corner').style.top);
    await waitFor(() => expect(parseFloat(screen.getByTestId('dmap-legend').style.top)).toBe(rowTop + 68 + 4));
  });

  it('when the corner row gets one line again, the top-left legend moves back up', async () => {
    let rowPx = 68;
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.testid === 'dmap-corner-row' ? rowPx : 0;
      },
    });
    const resized: Array<() => void> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resized.push(cb);
        }
        observe() {}
        disconnect() {}
      }
    );
    onTestFinished(() => {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
      vi.unstubAllGlobals();
    });
    await setup(withWarning({ show: true, corner: 'top-left' }));
    const top = () => parseFloat(screen.getByTestId('dmap-legend').style.top);
    const rowTop = parseFloat(screen.getByTestId('dmap-corner').style.top);
    await waitFor(() => expect(top()).toBe(rowTop + 68 + 4));
    // the panel gets wider: the row is one line of the problem icon (32 px)
    rowPx = 32;
    act(() => resized.forEach((cb) => cb()));
    await waitFor(() => expect(top()).toBe(rowTop + 32 + 4));
  });

  it('on a narrow panel the top-right legend goes below the reset button and the problem icon', async () => {
    const { wrapper } = await setup({
      ...withWarning({ show: true, corner: 'top-right' }),
      width: 400,
    });
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    await screen.findByRole('button', { name: 'Reset zoom' });
    // 4 px edge + 32 px button + 4 px gap
    expect(parseFloat(screen.getByTestId('dmap-legend').style.top)).toBeGreaterThanOrEqual(40);
  });

  it('keeps the tooltip of the reset button and its label', async () => {
    const { wrapper } = await setup();
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    const btn = await screen.findByRole('button', { name: 'Reset zoom' });
    expect(btn.getAttribute('aria-label')).toBe('Reset zoom');
  });

  describe.each(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const)('legend in the %s corner', (c) => {
    it('does not cover the reset button, the problem icon or the right-hand menu area', async () => {
      const { wrapper } = await setup(withWarning({ show: true, corner: c }));
      wheel(wrapper, { deltaY: -10, ctrlKey: true });
      const btn = await screen.findByRole('button', { name: 'Reset zoom' });
      const corner = screen.getByTestId('dmap-corner');
      const legend = screen.getByTestId('dmap-legend');
      expect(legend.getAttribute('data-dmap-corner')).toBe(c);
      // its own corner: not in the top-left stack. The top-left legend starts below the button and the problem icon.
      expect(corner.contains(legend)).toBe(false);
      if (c === 'top-left') {
        expect(legend.style.left).toBe('4px');
        // 4 px edge + 32 px button + 4 px gap
        expect(parseFloat(legend.style.top)).toBeGreaterThanOrEqual(40);
        expect(btn.compareDocumentPosition(legend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
      if (c === 'top-right') {
        // below the area of the panel menu button (28 px: the button and a gap), so the hover menu does not cover it
        expect(parseFloat(legend.style.top)).toBeGreaterThanOrEqual(32);
        expect(legend.style.right).toBe('4px');
      }
    });
  });

  it('a new panel size keeps the zoomed view and the reset button; a new zoom option resets the view', async () => {
    const p = props();
    const { wrapper, svgEl, base, rerender } = await setup(p);
    const settle = () =>
      act(async () => {
        await new Promise((done) => setTimeout(done, 50));
      });
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    await screen.findByRole('button', { name: 'Reset zoom' });
    const zoomed = svgEl.getAttribute('viewBox');
    expect(zoomed).not.toBe(base);
    // a refresh shows a scrollbar of the page: the panel is 15 px narrower
    rerender(<DrawioMapPanel {...p} width={785} />);
    await settle();
    expect(svgEl.getAttribute('viewBox')).toBe(zoomed);
    expect(reset()).not.toBeNull();
    // a new height keeps it too
    rerender(<DrawioMapPanel {...p} width={785} height={520} />);
    await settle();
    expect(svgEl.getAttribute('viewBox')).toBe(zoomed);
    expect(reset()).not.toBeNull();
    // the reset button still goes back to the configured view
    fireEvent.click(reset()!);
    await waitFor(() => expect(svgEl.getAttribute('viewBox')).toBe(base));
    expect(reset()).toBeNull();
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    await screen.findByRole('button', { name: 'Reset zoom' });
    rerender(
      <DrawioMapPanel
        {...p}
        width={785}
        height={520}
        options={{ ...options, zoom: { ...options.zoom, mode: 'fit-width' } }}
      />
    );
    await waitFor(() => expect(reset()).toBeNull());
    expect(svgEl.getAttribute('viewBox')).toBe(base);
  });

  it('the controls are in a box beside the stage; the offsets of a page scroll go on it, and a scroll renders nothing', async () => {
    // the panel is taller than the view (jsdom: 768 px): 100 px cut at the top, 52 px at the bottom
    const bounds = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(() => new DOMRect(0, -100, 800, 920));
    try {
      const { wrapper, container } = await setup(withWarning());
      const controls = screen.getByTestId('dmap-controls');
      expect(controls.parentElement).toBe(wrapper);
      for (const id of ['dmap-corner', 'dmap-legend', 'dmap-last-data']) {
        expect(controls.contains(screen.getByTestId(id)), id).toBe(true);
      }
      // the diagram is not in the box: a write of an offset computes no style of the svg again
      expect(controls.contains(screen.getByTestId('dmap-stage'))).toBe(false);
      expect(controls.querySelector('svg[data-dmap-root], [data-cell-id]')).toBeNull();
      expect(container.querySelector('[data-cell-id]')).not.toBeNull();
      expect(controls.style.getPropertyValue('--dmap-follow-top')).toBe('100px');
      expect(controls.style.getPropertyValue('--dmap-follow-bottom')).toBe('52px');
      expect(controls.hasAttribute('data-dmap-following')).toBe(true);
      expect(wrapper.getAttribute('style')).not.toContain('--dmap-follow');
      expect(wrapper.hasAttribute('data-dmap-following')).toBe(false);
      // the page scrolls: the offsets change in the event, and the view does not render
      const renders = work.viewRenders;
      bounds.mockImplementation(() => new DOMRect(0, -130, 800, 920));
      document.dispatchEvent(new Event('scroll'));
      expect(controls.style.getPropertyValue('--dmap-follow-top')).toBe('130px');
      expect(controls.style.getPropertyValue('--dmap-follow-bottom')).toBe('22px');
      expect(wrapper.getAttribute('style')).not.toContain('--dmap-follow');
      await act(async () => {
        await new Promise((done) => setTimeout(done, 50));
      });
      expect(work.viewRenders - renders).toBe(0);
    } finally {
      bounds.mockRestore();
    }
  });

  it('touch: one finger at the configured view does not pan; two fingers pinch; then one finger pans', async () => {
    const { wrapper, svgEl, base, half } = await setup();
    expect(wrapper.style.touchAction).toBe('pan-x pan-y');
    const t = (type: string, id: number, x: number, y: number) =>
      fireEvent[type as 'pointerDown'](wrapper, { pointerType: 'touch', pointerId: id, clientX: x, clientY: y });
    t('pointerDown', 1, 100, 100);
    t('pointerMove', 1, 100, 200);
    t('pointerUp', 1, 100, 200);
    expect(svgEl.getAttribute('viewBox')).toBe(base);
    expect(reset()).toBeNull();

    t('pointerDown', 1, 100, 100);
    t('pointerDown', 2, 200, 100);
    t('pointerMove', 1, 50, 100);
    t('pointerMove', 2, 250, 100);
    t('pointerUp', 1, 50, 100);
    t('pointerUp', 2, 250, 100);
    await screen.findByRole('button', { name: 'Reset zoom' });
    const zoomed = svgEl.getAttribute('viewBox')!;
    expect(Number(zoomed.split(' ')[2])).toBeLessThan(Number(base!.split(' ')[2]));
    expect(wrapper.style.touchAction).toBe('none');

    t('pointerDown', 1, 100, 100);
    t('pointerMove', 1, 150, 100);
    t('pointerUp', 1, 150, 100);
    await waitFor(() => expect(svgEl.getAttribute('viewBox')).not.toBe(zoomed));

    // a tap on a zoomed view still pins the card
    fireEvent.pointerDown(half(linkId), { pointerType: 'touch', pointerId: 3 });
    fireEvent.pointerUp(half(linkId), { pointerType: 'touch', pointerId: 3 });
    fireEvent.click(half(linkId));
    await screen.findByRole('dialog');
  });

  it('a gesture writes the view box on every move and commits the panel when it leaves the configured view and when it ends', async () => {
    let commits = 0;
    const r = render(
      <Profiler id="panel" onRender={() => commits++}>
        <DrawioMapPanel {...props()} />
      </Profiler>
    );
    await waitFor(() => expect(r.container.querySelector('polyline.dmap-half')).not.toBeNull());
    const svgEl = r.container.querySelector('svg')!;
    await waitFor(() => expect(svgEl.getAttribute('width')).toBe('100%'));
    const wrapper = screen.getByTestId('dmap-panel');
    const t = (type: string, id: number, x: number, y: number) =>
      fireEvent[type as 'pointerDown'](wrapper, { pointerType: 'touch', pointerId: id, clientX: x, clientY: y });
    // a pinch: the first move leaves the configured view (one commit: the reset button), the others write the view
    // box only, the end of the gesture commits the view
    await act(async () => {
      await Promise.resolve();
    });
    commits = 0;
    t('pointerDown', 1, 100, 100);
    t('pointerDown', 2, 200, 100);
    // a move beyond the tap slop (6 px) starts the pinch
    t('pointerMove', 1, 90, 100);
    t('pointerMove', 2, 210, 100);
    await screen.findByRole('button', { name: 'Reset zoom' });
    // the controls measured themselves after the flip; from here the moves write the view box only
    const afterFlip = commits;
    expect(afterFlip).toBeGreaterThan(0);
    const boxes = new Set<string>();
    for (let i = 2; i <= 8; i++) {
      t('pointerMove', 1, 100 - 10 * i, 100);
      t('pointerMove', 2, 200 + 10 * i, 100);
      boxes.add(svgEl.getAttribute('viewBox')!);
    }
    expect(boxes.size).toBe(7);
    expect(commits).toBe(afterFlip);
    t('pointerUp', 1, 20, 100);
    t('pointerUp', 2, 280, 100);
    await waitFor(() => expect(commits).toBeGreaterThan(afterFlip));
    // the wheel: the view box follows each event; the panel commits once the wheel settles
    commits = 0;
    const before = svgEl.getAttribute('viewBox');
    for (let i = 0; i < 5; i++) {
      wheel(wrapper, { deltaY: -10, ctrlKey: true });
    }
    expect(svgEl.getAttribute('viewBox')).not.toBe(before);
    expect(commits).toBe(0);
    await waitFor(() => expect(commits).toBe(1));
    r.unmount();
  });

  it('a mouse drag pans a zoomed view; the click after the drag pins no card', async () => {
    const { wrapper, svgEl, half } = await setup();
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    await screen.findByRole('button', { name: 'Reset zoom' });
    const zoomed = svgEl.getAttribute('viewBox');
    fireEvent.pointerDown(half(linkId), { pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(half(linkId), { pointerType: 'mouse', clientX: 60, clientY: 10 });
    fireEvent.pointerUp(half(linkId), { pointerType: 'mouse', clientX: 60, clientY: 10 });
    fireEvent.click(half(linkId));
    await waitFor(() => expect(svgEl.getAttribute('viewBox')).not.toBe(zoomed));
    expect(screen.queryByRole('dialog')).toBeNull();
    // the next click without a drag pins the card
    fireEvent.click(half(linkId));
    await screen.findByRole('dialog');
  });

  it('a mouse drag pans a zoomed view also when it starts on an element that stops the pointer events', async () => {
    // A chart region is a React portal in the diagram: a React handler above it that stops an event stops the native
    // event at the portal container, below the wrapper.
    const { wrapper, svgEl, half } = await setup();
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    await screen.findByRole('button', { name: 'Reset zoom' });
    const zoomed = svgEl.getAttribute('viewBox');
    const target = half(linkId);
    for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
      target.addEventListener(type, (e) => e.stopPropagation());
    }
    fireEvent.pointerDown(target, { pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(target, { pointerType: 'mouse', clientX: 60, clientY: 10 });
    fireEvent.pointerUp(target, { pointerType: 'mouse', clientX: 60, clientY: 10 });
    await waitFor(() => expect(svgEl.getAttribute('viewBox')).not.toBe(zoomed));
  });

  it('on a zoomed view one finger on a chart scrubs the chart; a mouse drag and two fingers still move the view', async () => {
    const { wrapper, svgEl, half } = await setup();
    wheel(wrapper, { deltaY: -10, ctrlKey: true });
    await screen.findByRole('button', { name: 'Reset zoom' });
    const zoomed = svgEl.getAttribute('viewBox');
    // the hover surface of a chart region (ChartHover)
    const chart = half(linkId);
    chart.setAttribute('data-testid', 'dmap-chart-hover');
    const t = (type: string, id: number, x: number, y: number, pointerType = 'touch') =>
      fireEvent[type as 'pointerDown'](chart, { pointerType, pointerId: id, button: 0, clientX: x, clientY: y });
    t('pointerDown', 1, 100, 100);
    t('pointerMove', 1, 160, 100);
    t('pointerUp', 1, 160, 100);
    expect(svgEl.getAttribute('viewBox')).toBe(zoomed);

    t('pointerDown', 1, 100, 100);
    t('pointerDown', 2, 200, 100);
    t('pointerMove', 1, 50, 100);
    t('pointerMove', 2, 250, 100);
    t('pointerUp', 1, 50, 100);
    t('pointerUp', 2, 250, 100);
    await waitFor(() => expect(svgEl.getAttribute('viewBox')).not.toBe(zoomed));

    const pinched = svgEl.getAttribute('viewBox');
    t('pointerDown', 4, 10, 10, 'mouse');
    t('pointerMove', 4, 60, 10, 'mouse');
    t('pointerUp', 4, 60, 10, 'mouse');
    await waitFor(() => expect(svgEl.getAttribute('viewBox')).not.toBe(pinched));
  });

  it('without Drag pan, a mouse drag at the configured view does not pan', async () => {
    const { wrapper, svgEl, base } = await setup();
    fireEvent.pointerDown(wrapper, { pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(wrapper, { pointerType: 'mouse', clientX: 60, clientY: 10 });
    fireEvent.pointerUp(wrapper, { pointerType: 'mouse', clientX: 60, clientY: 10 });
    expect(svgEl.getAttribute('viewBox')).toBe(base);
  });
});

describe('DrawioMapPanel problem list highlight', () => {
  const stageSvg = (container: HTMLElement) => container.querySelector('[data-testid="dmap-stage"] svg')!;
  const isHit = (container: HTMLElement, id: string) =>
    container.querySelector(`[data-cell-id="${id}"]`)!.classList.contains(LEGEND_HIT);
  const isDimmed = (container: HTMLElement, id: string) => {
    const g = container.querySelector(`[data-cell-id="${id}"]`)!;
    return g.classList.contains(LEGEND_MEMBER) && !g.classList.contains(LEGEND_HIT);
  };
  const active = (container: HTMLElement) => stageSvg(container).classList.contains(LEGEND_ACTIVE);

  it('a problem row lights its cells and dims the others; leave, blur and close clear; a panel-level row lights nothing', async () => {
    locationService.partial({ editPanel: 1 });
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
    // A missing attribute identifies cells. An unused class gives a panel-wide problem.
    const config = withClass('node-up', { match: { absent: 'job' } });
    config.classes.unused = { match: { key: 'job' }, status: 'up' };
    const { container } = render(<DrawioMapPanel {...props({ options: { ...options, config } })} />);
    fireEvent.click(await screen.findByTestId('dmap-problem-icon'));
    const rows = await screen.findAllByTestId('dmap-problem-item');
    const cellRow = rows.find((r) => r.textContent!.includes('no attribute "absent"'))!;
    const panelRow = rows.find((r) => r.textContent!.includes('No cell uses class "unused"'))!;
    expect(Number(cellRow.getAttribute('data-dmap-cells'))).toBeGreaterThan(0);
    expect(panelRow.hasAttribute('data-dmap-cells')).toBe(false);

    fireEvent.pointerEnter(cellRow);
    await waitFor(() => expect(active(container)).toBe(true));
    expect(isHit(container, 'pg-node~isp-a')).toBe(true);
    expect(isHit(container, 'pg-node~net-a')).toBe(true);
    // not a node-up cell: it dims, also with no legend entry under the pointer
    expect(isDimmed(container, 'pg-node~rtr-a')).toBe(true);
    fireEvent.pointerLeave(cellRow);
    await waitFor(() => expect(active(container)).toBe(false));

    // a panel-level row lights and dims nothing
    fireEvent.pointerEnter(panelRow);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(active(container)).toBe(false);
    expect(container.querySelector(`.${LEGEND_MEMBER}`)).toBeNull();

    // the keyboard: the focus on the row lights, the blur clears
    fireEvent.focus(cellRow);
    await waitFor(() => expect(active(container)).toBe(true));
    fireEvent.blur(cellRow);
    await waitFor(() => expect(active(container)).toBe(false));

    // the list closes while a row is lit: the highlight goes with it
    fireEvent.pointerEnter(cellRow);
    await waitFor(() => expect(active(container)).toBe(true));
    fireEvent.click(screen.getByTestId('dmap-problem-close'));
    await waitFor(() => expect(screen.queryByTestId('dmap-problem-list')).toBeNull());
    await waitFor(() => expect(active(container)).toBe(false));
  });

  it('a cell status row in the problem list lights its cells on hover and focus', async () => {
    const { container } = render(<DrawioMapPanel {...props()} />);
    fireEvent.click(await screen.findByTestId('dmap-problem-icon'));
    const rows = await screen.findAllByTestId('dmap-problem-item');
    const row = rows.find((r) => Number(r.getAttribute('data-dmap-cells')) > 0)!;
    fireEvent.pointerEnter(row);
    await waitFor(() => expect(active(container)).toBe(true));
    const hits = Array.from(container.querySelectorAll(`[data-cell-id].${LEGEND_HIT}`));
    expect(hits.length).toBeGreaterThanOrEqual(Number(row.getAttribute('data-dmap-cells')));
    fireEvent.pointerLeave(row);
    await waitFor(() => expect(active(container)).toBe(false));
    fireEvent.focus(row);
    await waitFor(() => expect(active(container)).toBe(true));
    fireEvent.blur(row);
    await waitFor(() => expect(active(container)).toBe(false));
  });
});

describe('DrawioMapPanel problem icon and grouping', () => {
  /**
   * `count` cells of the class `dev`, each with its own key. reasons[i] gives cell i a series of `q` with the value 0,
   * which a value mapping shows as the reason in red (critical). The other cells have no series: missing.
   */
  function statusPanel(count: number, reasons: Record<number, string> = {}, over: Partial<Options> = {}) {
    const cells = Array.from(
      { length: count },
      (_, i) =>
        `<g data-cell-id="c${i}" data-meta-bind="dev" data-meta-key="k${i}" transform="translate(${(i % 6) * 60} ${Math.floor(i / 6) * 50})"><rect width="40" height="30"/><text>C${i}</text></g>`
    ).join('');
    const svgText = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 250">${cells}</svg>`;
    const config: BindingConfig = {
      version: 4,
      freshness: '3x',
      classes: { dev: { match: { key: 'key' }, status: 'q' } },
      overrides: {},
    };
    const series = Object.entries(reasons).map(([i, reason]) =>
      frame('q', { key: `k${i}` }, [0], {
        mappings: [{ type: MappingType.ValueToText, options: { '0': { text: reason, color: 'red' } } }],
      })
    );
    const p = props();
    return props({
      options: {
        ...options,
        config,
        diagram: { xml: '', svg: svgText, hash: `band-${count}`, updatedAt: '' },
        ...over,
      },
      data: { ...p.data, series, request: { targets: [{ refId: 'q' }] } as never },
    });
  }
  const problemRows = () => screen.queryAllByTestId('dmap-problem-item');

  it('a focused problem row whose cells change at a refresh keeps focus and lights the new cells', async () => {
    const hit = (container: HTMLElement, id: string) =>
      container.querySelector(`[data-cell-id="${id}"]`)!.classList.contains(LEGEND_HIT);
    const { container, rerender } = render(<DrawioMapPanel {...statusPanel(2, { 1: 'Off' })} />);
    fireEvent.click(await screen.findByTestId('dmap-problem-icon'));
    const noDataBtn = () =>
      problemRows()
        .find((r) => r.textContent!.includes('no data'))!
        .querySelector('button') as HTMLElement;
    await waitFor(() => expect(noDataBtn()).toBeDefined());
    act(() => noDataBtn().focus());
    await waitFor(() => expect(hit(container, 'c0')).toBe(true));
    expect(hit(container, 'c1')).toBe(false);
    rerender(<DrawioMapPanel {...statusPanel(2, { 0: 'Off' })} />);
    await waitFor(() => expect(hit(container, 'c1')).toBe(true));
    expect(hit(container, 'c0')).toBe(false);
    expect(document.activeElement).toBe(noDataBtn());
    // the no-data problem goes, the critical problem stays: the light goes
    rerender(<DrawioMapPanel {...statusPanel(2, { 0: 'Off', 1: 'Off' })} />);
    await waitFor(() => expect(container.querySelector(`.${LEGEND_HIT}`)).toBeNull());
    expect(problemRows()).toHaveLength(1);
  });

  it('before the first result of a panel that Draw before data opened: grey cells and no problem icon', async () => {
    const key = openedPanelKey();
    const placeholder = { state: LoadingState.Done, series: [], timeRange: getDefaultTimeRange() };
    const p = statusPanel(3);
    const view = render(<DrawioMapPanel {...p} data={placeholder} onOptionsChange={key} />);
    await waitFor(() => expect(screen.getByTestId('dmap-panel').getAttribute('data-dmap-patched')).toBe('3'));
    expect(screen.queryByTestId('dmap-problem-icon')).toBeNull();
    expect(screen.getByTestId('dmap-panel').getAttribute('data-dmap-problems')).toBe('0');
    // the same placeholder for a panel that it did not open (no queries, or the option off): "No data"
    view.unmount();
    render(<DrawioMapPanel {...p} data={placeholder} />);
    const icon = await screen.findByTestId('dmap-problem-icon');
    expect(icon.getAttribute('aria-label')).toBe('1 problem, worst: warning');
    fireEvent.pointerEnter(icon, { pointerType: 'mouse' });
    expect(screen.getByTestId('dmap-problem-tooltip').textContent).toBe('3 cells have no data: query q');
  });

  it('merges 26 cells without data into one floating problem and gives the diagram the full panel height', async () => {
    render(<DrawioMapPanel {...statusPanel(26)} />);
    const icon = await screen.findByTestId('dmap-problem-icon');
    expect(icon.getAttribute('aria-label')).toBe('1 problem, worst: warning');
    expect(icon.getAttribute('data-dmap-severity')).toBe('warning');
    fireEvent.pointerEnter(icon, { pointerType: 'mouse' });
    expect(screen.getByTestId('dmap-problem-tooltip').textContent).toBe('26 cells have no data: query q');
    const stage = screen.getByTestId('dmap-stage');
    expect(parseFloat(stage.style.height)).toBe(600);
    expect(parseFloat(screen.getByTestId('dmap-corner').style.top)).toBe(4);
    expect(screen.getByTestId('dmap-panel').querySelector('svg .dmap-status-summary')).toBeNull();
  });

  it('merges status:query-failed into one datasource problem with affected cell count and query details', async () => {
    setDataSourceSrv({
      getInstanceSettings: (ref: { uid?: string }) => (ref.uid === 'vm' ? { name: 'VictoriaMetrics' } : undefined),
    } as never);
    onTestFinished(() => setDataSourceSrv(undefined as never));
    const p = statusPanel(3);
    const down = 'Post "http://vm:8428/api/v1/query_range": dial tcp: lookup vm: no such host';
    render(
      <DrawioMapPanel
        {...p}
        data={
          {
            ...p.data,
            series: [],
            state: LoadingState.Error,
            errors: [{ refId: 'q', message: down }],
            request: {
              targets: [{ refId: 'q', datasource: { uid: 'vm', type: 'prometheus' }, expr: 'up{site="$site"}' }],
            },
          } as never
        }
        replaceVariables={(t: string) => t.replace('$site', 'lab')}
      />
    );
    const icon = await screen.findByTestId('dmap-problem-icon');
    expect(icon.getAttribute('aria-label')).toBe('1 problem, worst: error');
    expect(icon.getAttribute('data-dmap-severity')).toBe('error');
    fireEvent.pointerEnter(icon, { pointerType: 'mouse' });
    expect(screen.getByTestId('dmap-problem-tooltip').textContent).toBe(
      'VictoriaMetrics is not reachable: 3 cells have no data'
    );
    fireEvent.click(icon);
    fireEvent.click(screen.getByTestId('dmap-problem-list').querySelector('button[aria-expanded="false"]')!);
    const details = screen.getByTestId('dmap-problem-details').textContent!;
    expect(details).toContain('Grafana cannot find the host of VictoriaMetrics.');
    expect(details).toContain('query q: up{site="lab"}');
    expect(details).toContain(`Error: ${down}`);
  });

  it('groups critical cells into one problem with up to 3 example values and sorts worst severity first', async () => {
    const reasons = { 0: 'Power lost', 1: 'Power lost', 2: 'Link down', 3: 'Fan failed', 4: 'Disk failed' };
    render(<DrawioMapPanel {...statusPanel(8, reasons)} />);
    const icon = await screen.findByTestId('dmap-problem-icon');
    expect(icon.getAttribute('aria-label')).toBe('2 problems, worst: error');
    fireEvent.click(icon);
    const items = problemRows();
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('5 cells are critical: query q');
    expect(items[1].textContent).toContain('3 cells have no data: query q');
    fireEvent.click(items[0].querySelector('button')!);
    expect(screen.getByTestId('dmap-problem-details').textContent).toContain(
      '(for example Power lost, Link down, Fan failed, and 1 more)'
    );
  });

  it('Show problems off (and saved summary.maxRows 0) hides data problems while panel edit keeps setup problems', async () => {
    const reasons = { 0: 'A', 1: 'B', 2: 'C' };
    const { rerender } = render(<DrawioMapPanel {...statusPanel(3, reasons, { problems: { show: true } })} />);
    await waitFor(() => expect(screen.getByTestId('dmap-problem-icon')).toBeTruthy());

    rerender(<DrawioMapPanel {...statusPanel(3, reasons, { problems: { show: false } })} />);
    expect(screen.queryByTestId('dmap-problem-icon')).toBeNull();
    expect(screen.getByTestId('dmap-stage').style.height).toBe('600px');

    rerender(<DrawioMapPanel {...statusPanel(3, reasons, { summary: { maxRows: 0 } })} />);
    expect(screen.queryByTestId('dmap-problem-icon')).toBeNull();

    // Panel edit still shows setup problems when Show problems is off
    act(() => locationService.partial({ editPanel: 1 }));
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
    rerender(
      <DrawioMapPanel
        {...statusPanel(3, reasons, {
          problems: { show: false },
          config: { version: 4, classes: { dev: { match: { key: 'key' }, status: 'q' }, unused: { extends: 'dev' } } },
        })}
      />
    );
    const icon = await screen.findByTestId('dmap-problem-icon');
    expect(icon.getAttribute('aria-label')).toBe('1 problem, worst: warning');
  });
});

describe('DrawioMapPanel cards only for cells with content', () => {
  /** The structure cells of a portograph sheet; the cells in `bound` carry bind=cards. */
  const structureSvg = (bound: string[]) => {
    const bind = (id: string) => (bound.includes(id) ? ` data-meta-bind="cards" data-meta-key="${id}"` : '');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200"><g data-cell-id="0" data-meta-pg-schema="1">
    <g data-cell-id="pg-layer~canvas"><g data-cell-id="pg-canvas"${bind('pg-canvas')}><rect id="bg" width="300" height="200"/></g></g>
    <g data-cell-id="pg-layer~diagram">
      <g data-cell-id="pg-group~core"${bind('pg-group~core')}><rect id="grp" x="5" y="5" width="200" height="120"/></g>
      <g data-cell-id="pg-groupTitle~core"${bind('pg-groupTitle~core')}><text id="grp-title">CORE</text></g>
      <g data-cell-id="pg-node~a" data-meta-pg-kind="node" data-meta-pg-id="a" data-meta-role="router"${bind('pg-node~a')}><rect id="na" x="10" y="10" width="40" height="30"/><text>A</text></g>
      <g data-cell-id="pg-node~b" data-meta-pg-kind="node" data-meta-pg-id="b"${bind('pg-node~b')}><rect id="nb" x="100" y="10" width="40" height="30"/><text>B</text></g>
      <g data-cell-id="pg-link~a-b" data-meta-pg-kind="link" data-meta-pg-id="a-b" data-meta-pg-from="a" data-meta-pg-to="b"${bind('pg-link~a-b')}><path id="lab" d="M50 25 L100 25" fill="none" stroke="#888" pointer-events="stroke"/></g>
      <g data-cell-id="pg-legend"${bind('pg-legend')}><rect id="leg" x="10" y="150" width="60" height="30"/></g>
      <g data-cell-id="chart-1" data-meta-pg-kind="other"${bind('chart-1')}><rect id="chart" x="220" y="150" width="60" height="30"/></g>
      <g data-cell-id="pg-icon~a" data-meta-pg-kind="node-icon" data-meta-pg-of="a"><ellipse id="icon-a" cx="20" cy="20" rx="5" ry="5"/></g>
      <g data-cell-id="pg-linkLabel~a-b" data-meta-pg-kind="link-label" data-meta-pg-of="a-b"><rect id="lbl-bg" x="60" y="15" width="20" height="10"/><text id="lbl">uplink</text></g>
    </g>
  </g></svg>`;
  };
  const ALL = ['pg-canvas', 'pg-group~core', 'pg-groupTitle~core', 'pg-node~a', 'pg-node~b', 'pg-link~a-b'].concat([
    'pg-legend',
    'chart-1',
  ]);
  /** A class with one metadata row: the card of each bound cell has that row and nothing else. */
  const config: BindingConfig = {
    version: 4,
    freshness: '3x',
    classes: { cards: { match: { key: 'key' }, rows: [{ kind: 'metadata', label: 'Role', text: '${key}' }] } },
    overrides: {},
  };
  function structurePanel(bound: string[], over: Partial<Options> = {}) {
    return props({
      options: {
        ...options,
        config,
        diagram: {
          xml: '',
          svg: structureSvg(bound),
          hash: `structure-${JSON.stringify([bound, over])}`,
          updatedAt: '',
        },
        ...over,
      },
    });
  }
  const at = async (id: string) => {
    const el = await waitFor(() => {
      const found = document.getElementById(id);
      expect(found).not.toBeNull();
      return found!;
    });
    return el;
  };
  const hover = async (id: string) =>
    fireEvent.pointerMove(await at(id), { pointerType: 'mouse', clientX: 20, clientY: 20 });

  it('opens no card for a cell without rows and links, and none for the empty background', async () => {
    render(<DrawioMapPanel {...structurePanel(['pg-node~a'])} />);
    await hover('na');
    expect((await screen.findByRole('tooltip')).textContent).toContain('Role');
    await hover('nb');
    expect(screen.queryByTestId('dmap-card')).toBeNull();
    fireEvent.click(await at('nb'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await hover('bg');
    expect(screen.queryByTestId('dmap-card')).toBeNull();
  });

  it('by default opens cards for nodes, links, ports and other cells, not for the canvas, groups and the legend', async () => {
    render(<DrawioMapPanel {...structurePanel(ALL)} />);
    await hover('chart');
    expect((await screen.findByRole('tooltip')).getAttribute('aria-label')).toBe('chart-1');
    await hover('na');
    expect((await screen.findByRole('tooltip')).getAttribute('aria-label')).toBe('A');
    await hover('lab');
    // the link is named by its two ends, not by its label
    expect((await screen.findByRole('tooltip')).getAttribute('aria-label')).toBe('A ↔ B');
    for (const id of ['bg', 'grp', 'grp-title', 'leg']) {
      await hover(id);
      expect(screen.queryByTestId('dmap-card')).toBeNull();
      fireEvent.click(await at(id));
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  });

  describe('a thin link near the pointer', () => {
    // the link runs from (50, 25) to (100, 25); root units are client px
    beforeEach(() => {
      fakeLayout(() => undefined);
    });
    afterEach(() => clearFakeLayout());
    const near = async (id: string, clientX: number, clientY: number) =>
      fireEvent.pointerMove(await at(id), { pointerType: 'mouse', clientX, clientY });
    const tooltip = async () => (await screen.findByRole('tooltip')).getAttribute('aria-label');

    it('a hover 6 px off the link opens its card and shows the hand cursor', async () => {
      render(<DrawioMapPanel {...structurePanel(ALL)} />);
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      expect(screen.getByTestId('dmap-stage').hasAttribute(NEAR_ATTR)).toBe(true);
      // 9 px off is outside the 8 px of a mouse: the card closes and the cursor is the plain one again
      await near('bg', 75, 34);
      await waitFor(() => expect(screen.queryByTestId('dmap-card')).toBeNull());
      expect(screen.getByTestId('dmap-stage').hasAttribute(NEAR_ATTR)).toBe(false);
    });

    it('dims the rest around a hovered link; with Hover focus off the focus is hidden and the card still opens', async () => {
      const { unmount } = render(<DrawioMapPanel {...structurePanel(ALL)} />);
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      expect(document.querySelector('svg.dmap-link-focus')).not.toBeNull();
      unmount();
      render(
        <DrawioMapPanel
          {...structurePanel(ALL, { hover: { kinds: ['node', 'link', 'port', 'other'], focus: false } })}
        />
      );
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      expect(screen.getByTestId('dmap-stage').hasAttribute(NEAR_ATTR)).toBe(true);
      // no focus is drawn while Shift is up; the wrapper keeps its hidden mark
      expect(document.querySelector('svg.dmap-link-focus')).toBeNull();
      expect(screen.getByTestId('dmap-panel').hasAttribute('data-dmap-focus-hidden')).toBe(true);
    });

    it('a pinned card keeps the focus of its link until the card closes', async () => {
      render(<DrawioMapPanel {...structurePanel(ALL)} />);
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      fireEvent.click(await at('bg'), { clientX: 75, clientY: 31 });
      expect(await screen.findByRole('dialog')).toBeTruthy();
      expect(document.querySelector('svg.dmap-link-focus')).not.toBeNull();
      // a pan or a zoom keeps the focus and its copies: they move with the view box
      const copies = [...document.querySelector('g.dmap-link-focus-layer')!.children];
      fireEvent(document.querySelector('svg.dmap-link-focus')!, new Event('dmap-layout'));
      expect([...document.querySelector('g.dmap-link-focus-layer')!.children]).toEqual(copies);
      expect(document.querySelector('svg.dmap-link-focus')).not.toBeNull();
      // the pointer leaves the panel, or clicks the pinned link again: the focus stays
      fireEvent.pointerLeave(screen.getByTestId('dmap-panel'));
      expect(document.querySelector('svg.dmap-link-focus')).not.toBeNull();
      fireEvent.click(await at('bg'), { clientX: 75, clientY: 31 });
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(document.querySelector('svg.dmap-link-focus')).not.toBeNull();
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(document.querySelector('svg.dmap-link-focus')).toBeNull();
    });

    it('Shift over a hover card hides the card and keeps the focus; a pinned card stays', async () => {
      render(<DrawioMapPanel {...structurePanel(ALL)} />);
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      const wrapper = screen.getByTestId('dmap-panel');
      fireEvent.keyDown(window, { key: 'Shift' });
      await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(false);
      expect(document.querySelector('svg.dmap-link-focus')).not.toBeNull();
      fireEvent.keyUp(window, { key: 'Shift' });
      expect(await tooltip()).toBe('A ↔ B');
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(false);
      // a capital letter typed in a field does not hide the hover
      const field = document.body.appendChild(document.createElement('input'));
      fireEvent.keyDown(field, { key: 'Shift' });
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(false);
      expect(screen.getByRole('tooltip')).toBeTruthy();
      field.remove();
      // a pinned card does not hide, and keeps its focus
      fireEvent.click(await at('bg'), { clientX: 75, clientY: 31 });
      expect(await screen.findByRole('dialog')).toBeTruthy();
      fireEvent.keyDown(window, { key: 'Shift' });
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(false);
      fireEvent.keyUp(window, { key: 'Shift' });
    });

    it('Shift with no hover turns the focus off for the whole map; the hover card still shows', async () => {
      render(<DrawioMapPanel {...structurePanel(ALL)} />);
      const wrapper = screen.getByTestId('dmap-panel');
      fireEvent.keyDown(window, { key: 'Shift' });
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(true);
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      // the focus is drawn; the attribute hides it
      expect(document.querySelector('svg.dmap-link-focus')).not.toBeNull();
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(true);
      // a pinned card keeps its focus while the key is still down
      fireEvent.click(await at('bg'), { clientX: 75, clientY: 31 });
      expect(await screen.findByRole('dialog')).toBeTruthy();
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(false);
      fireEvent.keyUp(window, { key: 'Shift' });
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(false);
    });

    it('Shift over a hover card keeps the cards hidden while the pointer moves to another cell', async () => {
      render(<DrawioMapPanel {...structurePanel(ALL)} />);
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      fireEvent.keyDown(window, { key: 'Shift' });
      await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
      await hover('na');
      await act(async () => {});
      expect(screen.queryByRole('tooltip')).toBeNull();
      expect(screen.getByTestId('dmap-panel').hasAttribute('data-dmap-focus-hidden')).toBe(false);
      fireEvent.keyUp(window, { key: 'Shift' });
      expect((await screen.findByRole('tooltip')).getAttribute('aria-label')).toBe('A');
    });

    it('a change of Hover focus while Shift is down ends what Shift hides', async () => {
      const { rerender } = render(<DrawioMapPanel {...structurePanel(ALL)} />);
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      fireEvent.keyDown(window, { key: 'Shift' });
      await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
      rerender(
        <DrawioMapPanel
          {...structurePanel(ALL, { hover: { kinds: ['node', 'link', 'port', 'other'], focus: 'off' } })}
        />
      );
      // the new options draw the diagram again: hover again
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      fireEvent.keyUp(window, { key: 'Shift' });
    });

    it('Hover focus Off: the focus is drawn only while Shift is down, and the card stays', async () => {
      render(
        <DrawioMapPanel
          {...structurePanel(ALL, { hover: { kinds: ['node', 'link', 'port', 'other'], focus: 'off' } })}
        />
      );
      const copies = () => document.querySelector('g.dmap-link-focus-layer')?.childElementCount ?? 0;
      const focused = () => document.querySelector('svg.dmap-link-focus') !== null;
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      const wrapper = screen.getByTestId('dmap-panel');
      // Shift up: no focus and no copies, only the near mark
      expect(focused()).toBe(false);
      expect(copies()).toBeLessThanOrEqual(1);
      expect(screen.getByTestId('dmap-stage').hasAttribute(NEAR_ATTR)).toBe(true);
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(true);
      // Shift down draws the focus of the hovered link at once, with no move of the pointer
      fireEvent.keyDown(window, { key: 'Shift' });
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(false);
      await waitFor(() => expect(focused()).toBe(true));
      expect(copies()).toBeGreaterThan(1);
      expect(await tooltip()).toBe('A ↔ B');
      // Shift up clears it; the hover card and the near mark stay
      fireEvent.keyUp(window, { key: 'Shift' });
      await waitFor(() => expect(focused()).toBe(false));
      expect(copies()).toBeLessThanOrEqual(1);
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(true);
      expect(screen.getByRole('tooltip')).toBeTruthy();
      expect(screen.getByTestId('dmap-stage').hasAttribute(NEAR_ATTR)).toBe(true);
      // Shift down again over the same cell, still with no move: the focus comes back
      fireEvent.keyDown(window, { key: 'Shift' });
      await waitFor(() => expect(focused()).toBe(true));
      // a hover with Shift held moves the focus to the new cell
      await hover('na');
      expect((await screen.findByRole('tooltip')).getAttribute('aria-label')).toBe('A');
      expect(focused()).toBe(true);
      fireEvent.keyUp(window, { key: 'Shift' });
      await waitFor(() => expect(focused()).toBe(false));
    });

    it('Hover focus Off: a pinned card gets its focus while Shift is down, and the card stays', async () => {
      render(
        <DrawioMapPanel
          {...structurePanel(ALL, { hover: { kinds: ['node', 'link', 'port', 'other'], focus: 'off' } })}
        />
      );
      const focused = () => document.querySelector('svg.dmap-link-focus') !== null;
      const wrapper = screen.getByTestId('dmap-panel');
      await near('bg', 75, 31);
      fireEvent.click(await at('bg'), { clientX: 75, clientY: 31 });
      expect(await screen.findByRole('dialog')).toBeTruthy();
      expect(focused()).toBe(false);
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(true);
      fireEvent.keyDown(window, { key: 'Shift' });
      await waitFor(() => expect(focused()).toBe(true));
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(false);
      // a pan or a zoom keeps the copies while Shift is down
      const kept = [...document.querySelector('g.dmap-link-focus-layer')!.children];
      fireEvent(document.querySelector('svg.dmap-link-focus')!, new Event('dmap-layout'));
      expect([...document.querySelector('g.dmap-link-focus-layer')!.children]).toEqual(kept);
      fireEvent.keyUp(window, { key: 'Shift' });
      await waitFor(() => expect(focused()).toBe(false));
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(wrapper.hasAttribute('data-dmap-focus-hidden')).toBe(true);
      // a pan with Shift up draws no focus
      fireEvent(screen.getByTestId('dmap-stage').querySelector('svg')!, new Event('dmap-layout'));
      expect(focused()).toBe(false);
      // a card pinned with Shift held keeps its focus until the key goes up
      fireEvent.keyDown(window, { key: 'Shift' });
      await waitFor(() => expect(focused()).toBe(true));
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(focused()).toBe(false);
      fireEvent.keyUp(window, { key: 'Shift' });
    });

    it('the mark stays when the pointer moves from near the link onto it or its label', async () => {
      render(<DrawioMapPanel {...structurePanel(ALL)} />);
      await near('bg', 75, 31);
      expect(await tooltip()).toBe('A ↔ B');
      const stage = screen.getByTestId('dmap-stage');
      expect(stage.hasAttribute(NEAR_ATTR)).toBe(true);
      await near('lab', 75, 25);
      expect(await tooltip()).toBe('A ↔ B');
      expect(stage.hasAttribute(NEAR_ATTR)).toBe(true);
      await near('lbl-bg', 75, 25);
      expect(stage.hasAttribute(NEAR_ATTR)).toBe(true);
      // a node under the pointer takes the mark away
      await near('na', 48, 28);
      expect(await tooltip()).toBe('A');
      expect(stage.hasAttribute(NEAR_ATTR)).toBe(false);
    });

    it('a node under the pointer wins over a link inside the radius', async () => {
      render(<DrawioMapPanel {...structurePanel(ALL)} />);
      // (48, 28) is inside node A and 2 px from the link
      await near('na', 48, 28);
      expect(await tooltip()).toBe('A');
      expect(screen.getByTestId('dmap-stage').hasAttribute(NEAR_ATTR)).toBe(false);
    });

    it('a tap 14 px off the link pins its card; a mouse click as far off does not', async () => {
      render(<DrawioMapPanel {...structurePanel(ALL)} />);
      fireEvent.click(await at('bg'), { clientX: 75, clientY: 39 });
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.pointerDown(await at('bg'), { pointerType: 'touch', clientX: 75, clientY: 39 });
      fireEvent.click(await at('bg'), { clientX: 75, clientY: 39 });
      expect((await screen.findByRole('dialog')).getAttribute('aria-label')).toBe('A ↔ B');
    });

    it('a link outside the hover kinds is not caught', async () => {
      render(<DrawioMapPanel {...structurePanel(ALL.filter((id) => id !== 'pg-link~a-b'))} />);
      await near('bg', 75, 28);
      expect(screen.queryByTestId('dmap-card')).toBeNull();
      expect(screen.getByTestId('dmap-stage').hasAttribute(NEAR_ATTR)).toBe(false);
    });
  });

  it('the icon and the link label open the card of their node and link, not a card of their own', async () => {
    render(<DrawioMapPanel {...structurePanel(ALL)} />);
    await hover('na');
    const node = (await screen.findByRole('tooltip')).textContent;
    await hover('icon-a');
    const icon = await screen.findByRole('tooltip');
    expect(icon.getAttribute('aria-label')).toBe('A');
    expect(icon.textContent).toBe(node);
    await hover('lbl-bg');
    expect((await screen.findByRole('tooltip')).getAttribute('aria-label')).toBe('A ↔ B');
    fireEvent.click(await at('icon-a'));
    expect((await screen.findByRole('dialog')).getAttribute('aria-label')).toBe('A');
  });

  it('marks only the cells that open a card, and their parts, as interactive buttons', async () => {
    const { container } = render(<DrawioMapPanel {...structurePanel(ALL.filter((id) => id !== 'pg-node~b'))} />);
    const marked = () =>
      Array.from(container.querySelectorAll('[data-dmap-interactive]'), (el) => el.getAttribute('data-cell-id')).sort();
    await waitFor(() =>
      expect(marked()).toEqual(['chart-1', 'pg-icon~a', 'pg-linkLabel~a-b', 'pg-link~a-b', 'pg-node~a'])
    );
    const group = (id: string) => container.querySelector(`[data-cell-id="${id}"]`)!;
    expect(group('pg-node~a').getAttribute('role')).toBe('button');
    for (const id of ['0', 'pg-canvas', 'pg-group~core', 'pg-legend', 'pg-node~b']) {
      expect(group(id).hasAttribute('role')).toBe(false);
      expect(group(id).hasAttribute('tabindex')).toBe(false);
    }
  });

  it('updates the interactive link aria-label after a reconnect with the same SVG and values', async () => {
    const svg = structureSvg(['pg-link~a-b']).replace(
      '</svg>',
      '<g data-cell-id="pg-node~c" data-meta-pg-kind="node" data-meta-pg-id="c"><text>C</text></g></svg>'
    );
    const panel = (target: string) =>
      structurePanel(['pg-link~a-b'], {
        diagram: {
          svg,
          xml: `<mxGraphModel><root><mxCell id="pg-link~a-b" edge="1" source="pg-node~a" target="pg-node~${target}"/></root></mxGraphModel>`,
          hash: 'reconnect-accessible-title',
          updatedAt: '',
        },
      });
    const { container, rerender } = render(<DrawioMapPanel {...panel('b')} />);
    const link = () => container.querySelector('[data-cell-id="pg-link~a-b"]')!;
    await waitFor(() => expect(link().getAttribute('aria-label')).toBe('A ↔ B'));
    const original = link();
    expect(original.getAttribute('role')).toBe('button');
    rerender(<DrawioMapPanel {...panel('c')} />);
    await waitFor(() => expect(link().getAttribute('aria-label')).toBe('A ↔ C'));
    expect(link()).toBe(original);
  });

  it('Hover kinds selects the cells that open a card', async () => {
    render(<DrawioMapPanel {...structurePanel(ALL, { hover: { kinds: ['node', 'group'] } })} />);
    await hover('lab');
    expect(screen.queryByTestId('dmap-card')).toBeNull();
    await hover('grp');
    expect((await screen.findByRole('tooltip')).getAttribute('aria-label')).toBe('CORE');
    await hover('na');
    expect((await screen.findByRole('tooltip')).getAttribute('aria-label')).toBe('A');
  });
});

describe('DrawioMapPanel legend rows of the diagram', () => {
  const svgWith = (
    symbol: boolean
  ) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200"><g data-cell-id="0" data-meta-pg-schema="1">
    <g data-cell-id="pg-node~a" data-meta-pg-kind="node" data-meta-pg-id="a"${symbol ? ' data-meta-pg-symbol="router"' : ''}><rect id="na" width="40" height="30"/></g>
    <g data-cell-id="pg-node~b" data-meta-pg-kind="node" data-meta-pg-id="b"${symbol ? ' data-meta-pg-symbol="modem"' : ''}><rect id="nb" x="100" width="40" height="30"/></g>
    <g data-cell-id="pg-legendRow~symbol:router"><rect id="row" x="10" y="150" width="60" height="30"/></g>
  </g></svg>`;
  const panel = (symbol: boolean) =>
    props({
      options: {
        ...options,
        diagram: { xml: '', svg: svgWith(symbol), hash: `rows-${symbol}`, updatedAt: '' },
      },
    });
  const row = async () =>
    waitFor(() => {
      const el = document.getElementById('row');
      expect(el).not.toBeNull();
      return el!;
    });

  it('a row with a symbol marks the nodes of that symbol and dims the others; leaving restores', async () => {
    const { container } = render(<DrawioMapPanel {...panel(true)} />);
    const el = await row();
    const root = container.querySelector('[data-testid="dmap-stage"] > svg')!;
    fireEvent(el, Object.assign(new Event('pointerover', { bubbles: true }), { pointerType: 'mouse' }));
    await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(true));
    expect(Array.from(container.querySelectorAll('.dmap-legend-hit'), (e) => e.getAttribute('data-cell-id'))).toEqual([
      'pg-node~a',
    ]);
    expect(container.querySelector('[data-cell-id="pg-node~b"]')!.classList.contains('dmap-legend-member')).toBe(true);
    fireEvent(root, Object.assign(new Event('pointerleave'), { pointerType: 'mouse' }));
    await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(false));
    expect(container.querySelector('.dmap-legend-hit, .dmap-legend-member')).toBeNull();
  });

  it('a row hover does not render the panel view', async () => {
    const { container } = render(<DrawioMapPanel {...panel(true)} />);
    const el = await row();
    const root = container.querySelector('[data-testid="dmap-stage"] > svg')!;
    await act(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    const renders = work.viewRenders;
    fireEvent(el, Object.assign(new Event('pointerover', { bubbles: true }), { pointerType: 'mouse' }));
    await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(true));
    fireEvent(root, Object.assign(new Event('pointerleave'), { pointerType: 'mouse' }));
    await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(false));
    expect(work.viewRenders).toBe(renders);
  });

  it('a diagram without pg-symbol does nothing', async () => {
    const { container } = render(<DrawioMapPanel {...panel(false)} />);
    const el = await row();
    // The paint runs in an animation frame: the test advances the frames, so the whole window is observed at once.
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    fireEvent(el, Object.assign(new Event('pointerover', { bubbles: true }), { pointerType: 'mouse' }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(container.querySelector('svg.dmap-legend-active')).toBeNull();
  });
});

describe('DrawioMapPanel colour legend', () => {
  const legend = () => screen.queryByTestId('dmap-legend');
  const openLegend = () =>
    props({ options: { ...options, legend: { show: true, corner: 'bottom-right', collapsed: false } } });
  async function setup(p = props()) {
    const r = render(<DrawioMapPanel {...p} />);
    await waitFor(() => expect(r.container.querySelector('polyline.dmap-half')).not.toBeNull());
    return r;
  }

  it('legend.show false hides it; another corner moves it; the chip opens it outside the stage and opens no card', async () => {
    const { rerender } = await setup(
      props({ options: { ...options, legend: { show: false, corner: 'bottom-right' } } })
    );
    expect(legend()).toBeNull();
    rerender(<DrawioMapPanel {...props({ options: { ...options, legend: { show: true, corner: 'top-left' } } })} />);
    expect(legend()!.getAttribute('data-dmap-corner')).toBe('top-left');
    const chip = within(legend()!).getByRole('button', { name: 'Legend' });
    fireEvent.click(chip);
    expect(within(legend()!).getAllByTestId('dmap-legend-block').length).toBeGreaterThan(0);
    // outside the stage, so zoom, pan and the stage scroll do not move it
    expect(screen.getByTestId('dmap-stage').contains(legend()!)).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('ignores the legend.maxBlocks that 1.2 saved: every block shows, with no "+N more" line', async () => {
    const legendOld = { show: true, corner: 'bottom-right', collapsed: false, maxBlocks: 1 } as Options['legend'];
    await setup(props({ options: { ...options, legend: legendOld } }));
    expect(within(legend()!).getAllByTestId('dmap-legend-block').length).toBeGreaterThan(1);
    expect(legend()!.textContent).not.toMatch(/\+\d+ more/);
  });

  it('has a block for the status refId and a State block for the cells with no value', async () => {
    await setup(openLegend());
    const titles = within(legend()!)
      .getAllByTestId('dmap-legend-block')
      .map((b) => b.getAttribute('aria-label'));
    expect(titles).toEqual(expect.arrayContaining(['up', 'State', 'Link load %']));
  });

  it('hovering an entry highlights the cells in that band and dims the others; leaving clears it', async () => {
    const { container } = await setup(openLegend());
    expect(legend()!.getAttribute('data-dmap-corner')).toBe('bottom-right');
    const block = within(legend()!)
      .getAllByTestId('dmap-legend-block')
      .find((b) => b.getAttribute('aria-label') === 'Link load %')!;
    const entry = within(block)
      .getAllByTestId('dmap-legend-entry')
      .find((e) => !e.getAttribute('aria-label')!.endsWith(': 0 elements'))!;
    fireEvent.pointerEnter(entry);
    const root = container.querySelector('[data-testid="dmap-stage"] > svg')!;
    await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(true));
    const hits = Array.from(container.querySelectorAll('.dmap-legend-hit'), (el) => el.getAttribute('data-cell-id'));
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((id) => id!.startsWith('pg-link'))).toBe(true);
    fireEvent.pointerLeave(entry);
    await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(false));
    expect(container.querySelector('.dmap-legend-hit, .dmap-legend-member')).toBeNull();
  });

  describe('highlight cost', () => {
    const nextFrame = () => act(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    /** A settled panel with an open legend: an entry that has cells, and the stage root. */
    async function settled() {
      const r = await setup(openLegend());
      await nextFrame();
      await nextFrame();
      const block = within(legend()!)
        .getAllByTestId('dmap-legend-block')
        .find((b) => b.getAttribute('aria-label') === 'Link load %')!;
      const entry = within(block)
        .getAllByTestId('dmap-legend-entry')
        .find((e) => !e.getAttribute('aria-label')!.endsWith(': 0 elements'))!;
      const root = r.container.querySelector('[data-testid="dmap-stage"] > svg')!;
      return { ...r, entry, root };
    }
    const hits = (container: Element) =>
      Array.from(container.querySelectorAll('.dmap-legend-hit'), (el) => el.getAttribute('data-cell-id'));

    it('a pointer and a focus on an entry mark the cells and do not render the panel view or apply the patches', async () => {
      const { container, entry, root } = await settled();
      const renders = work.viewRenders;
      const applied = work.applied.length;
      fireEvent.pointerEnter(entry, { pointerType: 'mouse' });
      await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(true));
      const byPointer = hits(container);
      expect(byPointer.length).toBeGreaterThan(0);
      fireEvent.pointerLeave(entry, { pointerType: 'mouse' });
      await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(false));
      act(() => entry.focus());
      await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(true));
      expect(hits(container)).toEqual(byPointer);
      act(() => entry.blur());
      await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(false));
      expect(container.querySelector('.dmap-legend-hit, .dmap-legend-member')).toBeNull();
      expect(work.viewRenders).toBe(renders);
      expect(work.applied.length).toBe(applied);
    });

    it('a pinned card stays open and pinned during a legend hover', async () => {
      const { container, entry, root } = await settled();
      fireEvent.click(container.querySelector('polyline.dmap-half')!, { clientX: 50, clientY: 40 });
      const dialog = await screen.findByRole('dialog');
      await nextFrame();
      const renders = work.viewRenders;
      fireEvent.pointerEnter(entry, { pointerType: 'mouse' });
      await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(true));
      fireEvent.pointerLeave(entry, { pointerType: 'mouse' });
      await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(false));
      expect(screen.getByRole('dialog')).toBe(dialog);
      expect(dialog.getAttribute('data-pinned')).toBe('true');
      expect(work.viewRenders).toBe(renders);
    });

    it('a data refresh during a hover keeps the marks on the cells of the entry now', async () => {
      const { container, entry, root, rerender } = await settled();
      fireEvent.pointerEnter(entry, { pointerType: 'mouse' });
      await waitFor(() => expect(root.classList.contains('dmap-legend-active')).toBe(true));
      const before = hits(container);
      rerender(<DrawioMapPanel {...openLegend()} />);
      await nextFrame();
      await nextFrame();
      expect(root.classList.contains('dmap-legend-active')).toBe(true);
      expect(hits(container)).toEqual(before);
    });
  });
});

describe('DrawioMapPanel last data timestamp', () => {
  const stamp = () => screen.queryByTestId('dmap-last-data');
  // the newest sample of the demo series is in the cpu frame; another frame ends later
  const LAST = Date.UTC(2026, 9, 29, 9, 32, 5);
  const late = toDataFrame({
    refId: 'late',
    fields: [
      { name: 'Time', type: FieldType.time, values: [LAST - 60000, LAST] },
      { name: 'Value', type: FieldType.number, values: [1, 2] },
    ],
  });
  const withData = (over: Partial<PanelProps<Options>> = {}) =>
    props({
      timeZone: 'Asia/Tokyo',
      data: { series: [...demoSeries(), late], state: LoadingState.Done, timeRange: getDefaultTimeRange() },
      ...over,
    });
  async function setup(p = withData()) {
    const r = render(<DrawioMapPanel {...p} />);
    await waitFor(() => expect(r.container.querySelector('polyline.dmap-half')).not.toBeNull());
    return r;
  }

  it('shows the newest sample time of all frames in the dashboard time zone; old options without the switch show it', async () => {
    const demoLast = Math.max(...demoSeries().flatMap((f) => f.fields[0].values as number[]));
    const late2 = toDataFrame({
      refId: 'late',
      fields: [
        { name: 'Time', type: FieldType.time, values: [demoLast + 3_600_000] },
        { name: 'Value', type: FieldType.number, values: [1] },
      ],
    });
    // `options` has no legend key: an old saved panel
    await setup(
      withData({
        data: { series: [...demoSeries(), late2], state: LoadingState.Done, timeRange: getDefaultTimeRange() },
      })
    );
    const at = new Date(demoLast + 3_600_000);
    expect(stamp()!.textContent).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \+09:00$/);
    expect(stamp()!.getAttribute('datetime')).toBe(at.toISOString());
  });

  it('formats a fixed time with the year, the clock time and the offset', async () => {
    await setup(withData({ data: { series: [late], state: LoadingState.Done, timeRange: getDefaultTimeRange() } }));
    expect(stamp()!.textContent).toBe('2026-10-29 18:32:05 +09:00');
  });

  it('the switch turns it off; a panel with no data shows none', async () => {
    const { rerender } = await setup(
      withData({ options: { ...options, legend: { show: true, corner: 'bottom-right', timestamp: false } } })
    );
    expect(stamp()).toBeNull();
    rerender(
      <DrawioMapPanel
        {...withData({ data: { series: [], state: LoadingState.Done, timeRange: getDefaultTimeRange() } })}
      />
    );
    expect(stamp()).toBeNull();
    rerender(<DrawioMapPanel {...withData()} />);
    expect(stamp()).not.toBeNull();
  });

  it('a pointer or the focus shows the tooltip in a sandbox host; a tap toggles it; it opens no card', async () => {
    await setup(withData({ data: { series: [late], state: LoadingState.Done, timeRange: getDefaultTimeRange() } }));
    const el = stamp()!;
    expect(el.getAttribute('aria-label')).toBe('Last data timestamp: 2026-10-29 18:32:05 +09:00 (Asia/Tokyo)');
    const tip = () => screen.queryByTestId('dmap-last-data-tooltip');
    fireEvent.pointerEnter(el, { pointerType: 'mouse' });
    expect(tip()!.textContent).toMatch(/^Last data timestamp: 2026-10-29 18:32:05 \+09:00 \(Asia\/Tokyo, .+ ago\)$/);
    expect(tip()!.closest('[data-plugin-sandbox]')?.parentElement).toBe(document.body);
    expect(el.getAttribute('aria-describedby')).toBe(tip()!.id);
    fireEvent.pointerLeave(el, { pointerType: 'mouse' });
    expect(tip()).toBeNull();
    act(() => el.focus());
    expect(tip()).not.toBeNull();
    act(() => el.blur());
    expect(tip()).toBeNull();
    fireEvent.pointerDown(el, { pointerType: 'touch' });
    fireEvent.click(el);
    expect(tip()).not.toBeNull();
    fireEvent.click(el);
    expect(tip()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a scroll of the page closes the tooltip; after a tap and a blur, the focus shows it again', async () => {
    await setup(withData({ data: { series: [late], state: LoadingState.Done, timeRange: getDefaultTimeRange() } }));
    const el = stamp()!;
    const tip = () => screen.queryByTestId('dmap-last-data-tooltip');
    // a tap gives the focus, then the click
    fireEvent.pointerDown(el, { pointerType: 'touch' });
    act(() => el.focus());
    expect(tip()).toBeNull();
    fireEvent.click(el);
    expect(tip()).not.toBeNull();
    fireEvent.scroll(window);
    expect(tip()).toBeNull();
    act(() => el.blur());
    act(() => el.focus());
    expect(tip()).not.toBeNull();
  });

  it('an open top-right legend ends above the timestamp in a narrow visible part; a scroll renders no view', async () => {
    // The panel is 800 x 920 and the page shows only its last 170 px (jsdom view: 768 px): the legend moves down into
    // this part, and the timestamp is at its bottom. jsdom has no layout: the boxes below follow the CSS of the items.
    const PANEL = { top: -750, width: 800, height: 920 };
    const NATURAL = 300;
    const px = (value: string) => parseFloat(value) || 0;
    const controlsVar = (name: string) => screen.getByTestId('dmap-controls').style.getPropertyValue(name);
    /** The drawn height of the legend: its content, cut by its CSS max-height (`followMaxHeight`). */
    const legendHeight = (el: HTMLElement) => {
      const content = el.querySelector('[data-testid="dmap-legend-block"]') ? NATURAL : 28;
      const m =
        /^min\(([\d.]+)px, max\(([\d.]+)px, calc\(var\(--dmap-follow-visible, ([\d.]+)px\) - ([\d.]+)px\)\)\)$/.exec(
          el.style.maxHeight
        );
      if (!m) {
        return Math.min(content, PANEL.height / 2);
      }
      const [cap, least, whole, inset] = m.slice(1).map(Number);
      const visible = controlsVar('--dmap-follow-visible');
      return Math.min(content, cap, Math.max(least, (visible ? px(visible) : whole) - inset));
    };
    const box = (x: number, y: number, width: number, height: number) =>
      ({ x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const el = this as HTMLElement;
      const id = el.dataset?.testid;
      if (id === 'dmap-legend') {
        const y = PANEL.top + px(el.style.top) + px(controlsVar('--dmap-follow-top'));
        return box(PANEL.width - 4 - 200, y, 200, legendHeight(el));
      }
      if (id === 'dmap-last-data') {
        const x = el.style.left ? px(el.style.left) : PANEL.width - px(el.style.right) - 150;
        const y = PANEL.top + PANEL.height - px(el.style.bottom) - 28 - px(controlsVar('--dmap-follow-bottom'));
        return box(x, y, 150, 28);
      }
      return box(0, PANEL.top, PANEL.width, PANEL.height);
    });
    const isLegend = (el: HTMLElement) => el.dataset?.testid === 'dmap-legend';
    const heights = [
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return isLegend(this) ? Math.max(legendHeight(this), this.querySelector('ul') ? NATURAL : 28) - 2 : 0;
      }),
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return isLegend(this) ? legendHeight(this) - 2 : 0;
      }),
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return isLegend(this) ? legendHeight(this) : 0;
      }),
    ];
    // the size observers of the panel: `resized` calls them all, as the browser does after a layout
    const observers: Array<() => void> = [];
    class Observer {
      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        observers.push(() => callback([]));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', Observer);
    onTestFinished(() => {
      rect.mockRestore();
      heights.forEach((spy) => spy.mockRestore());
      vi.unstubAllGlobals();
    });
    const resized = () =>
      act(async () => {
        observers.forEach((report) => report());
        await new Promise((done) => setTimeout(done, 30));
      });

    await setup(
      withData({
        height: PANEL.height,
        options: { ...options, legend: { show: true, corner: 'top-right', collapsed: true } },
      })
    );
    await resized();
    const legend = screen.getByTestId('dmap-legend');
    const handle = within(legend).getByRole('button', { name: 'Legend' });
    expect(controlsVar('--dmap-follow-visible')).toBe('170px');
    // the timestamp stays at the bottom-right corner, below the legend
    expect(stamp()!.style.right).toBe('4px');
    /** The legend ends at least 4 px above the timestamp, and both are in the visible part of the panel. */
    const apart = () => {
      const l = legend.getBoundingClientRect();
      const t = stamp()!.getBoundingClientRect();
      expect(l.top).toBeGreaterThanOrEqual(0);
      expect(t.bottom).toBeLessThanOrEqual(PANEL.top + PANEL.height);
      expect(t.top - l.bottom, `legend bottom ${l.bottom}, timestamp top ${t.top}`).toBeGreaterThanOrEqual(4);
      return l.height;
    };
    expect(apart()).toBe(28);

    // open while scrolled: the legend is cut above the row of the timestamp, and its entries scroll in it
    fireEvent.click(handle, { detail: 1 });
    await resized();
    expect(handle.getAttribute('aria-expanded')).toBe('true');
    expect(apart()).toBe(170 - 32 - 4 - 32);

    // the page scrolls: more of the panel shows, then less. Nothing renders, and the two stay apart.
    const renders = work.viewRenders;
    for (const top of [-740, -720, -690, -730, -760, -790]) {
      PANEL.top = top;
      document.dispatchEvent(new Event('scroll'));
      await resized();
      expect(controlsVar('--dmap-follow-visible')).toBe(`${PANEL.height + top}px`);
      expect(apart()).toBe(PANEL.height + top - 32 - 4 - 32);
    }
    expect(work.viewRenders - renders).toBe(0);

    // close and open again while scrolled
    fireEvent.click(handle, { detail: 1 });
    await resized();
    expect(apart()).toBe(28);
    fireEvent.click(handle, { detail: 1 });
    await resized();
    expect(apart()).toBe(PANEL.height + PANEL.top - 32 - 4 - 32);

    // with the whole panel in view the legend has the cap of its corner again: the timestamp is far below it
    PANEL.top = 0;
    PANEL.height = 700;
    document.dispatchEvent(new Event('scroll'));
    await resized();
    expect(controlsVar('--dmap-follow-visible')).toBe('');
  });

  it('sits directly left of a bottom-right legend, in the same row', async () => {
    // jsdom has no layout: the panel is 800 x 600, the legend chip 90 x 28 at its corner, the timestamp 160 px wide
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const box = (x: number, y: number, width: number, height: number) =>
        ({ x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;
      const id = (this as HTMLElement).dataset?.testid;
      if (id === 'dmap-legend') {
        return box(800 - 4 - 90, 600 - 4 - 28, 90, 28);
      }
      if (id === 'dmap-last-data') {
        return box(0, 0, 160, 28);
      }
      return box(0, 0, 800, 600);
    });
    onTestFinished(() => rect.mockRestore());
    await setup();
    await waitFor(() => expect(stamp()!.style.right).toBe(`${4 + 90 + 4}px`));
    expect(stamp()!.style.bottom).toBe('4px');
  });
});

describe('DrawioMapPanel refresh and freshness', () => {
  const small =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><g data-cell-id="a" data-meta-bind="dev" data-meta-key="k"><rect width="40" height="30"/><text>A</text></g><g data-cell-id="b"><rect x="50" width="40" height="30"/><text>B</text></g></svg>';
  const diagram = { xml: '<mxfile/>', svg: small, hash: 'popup-panel', updatedAt: '' };
  /** Count the applier calls on the panel stage. */
  const panelApplies = () =>
    work.applied.filter((index) =>
      (index as Map<string, { group: Element }>).values().next().value?.group.closest('[data-testid="dmap-stage"]')
    ).length;
  const halves = (root: Element) =>
    Array.from(root.querySelectorAll('polyline.dmap-half'))
      .map((el) => el.outerHTML)
      .join('\n');
  const seriesWith = (value: number) => {
    const base = props({ id: 61 });
    return {
      ...base.data,
      series: [frame('wan_tx', { job: 'node-isp-a', device: 'pppoe' }, [value]), ...base.data.series.slice(1)],
    };
  };

  it('an OS colour scheme change runs the applier once more with the same picture; the listener goes on unmount', async () => {
    const listeners = new Set<() => void>();
    const media = {
      matches: false,
      media: '(prefers-color-scheme: dark)',
      addEventListener: (_: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
    };
    vi.stubGlobal('matchMedia', () => media);
    try {
      const base = props({ id: 61 });
      const view = render(<DrawioMapPanel {...base} data={seriesWith(10e6)} />);
      await waitFor(() => expect(view.container.querySelectorAll('polyline.dmap-half').length).toBeGreaterThan(0));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const panel = screen.getByTestId('dmap-panel');
      const picture = halves(panel);
      const applies = panelApplies();
      expect(listeners.size).toBeGreaterThan(0);
      media.matches = true;
      act(() => listeners.forEach((cb) => cb()));
      await waitFor(() => expect(panelApplies()).toBe(applies + 1));
      expect(halves(panel)).toBe(picture);
      view.unmount();
      expect(listeners.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a data refresh with equal values keeps the overlay elements; a changed value updates them in place', async () => {
    const base = props({ id: 61 });
    const view = render(<DrawioMapPanel {...base} data={seriesWith(10e6)} />);
    await waitFor(() => expect(view.container.querySelectorAll('polyline.dmap-half').length).toBeGreaterThan(0));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const panel = screen.getByTestId('dmap-panel');
    const elements = () => Array.from(panel.querySelectorAll('polyline.dmap-half, polygon.dmap-arrow'));
    const before = elements();
    const picture = halves(panel);
    // the same values in a new data object: the same elements, the same picture
    view.rerender(<DrawioMapPanel {...base} data={seriesWith(10e6)} />);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(elements().every((el, i) => el.isSameNode(before[i]))).toBe(true);
    expect(halves(panel)).toBe(picture);
    // a new value: the same elements with a new stroke
    view.rerender(<DrawioMapPanel {...base} data={seriesWith(95e6)} />);
    await waitFor(() => expect(halves(panel)).not.toBe(picture));
    expect(elements().every((el, i) => el.isSameNode(before[i]))).toBe(true);
  });

  it('makes a fixed number of DOM mutations in the stage over four refreshes of the demo diagram', async () => {
    const base = props({ id: 61 });
    const view = render(<DrawioMapPanel {...base} data={seriesWith(10e6)} />);
    await waitFor(() => expect(view.container.querySelectorAll('polyline.dmap-half').length).toBeGreaterThan(0));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    let count = 0;
    const observer = new MutationObserver((records) => (count += records.length));
    observer.observe(screen.getByTestId('dmap-stage'), {
      subtree: true,
      attributes: true,
      childList: true,
      characterData: true,
    });
    for (const value of [95e6, 5e6, 5e6, 99e6]) {
      view.rerender(<DrawioMapPanel {...base} data={seriesWith(value)} />);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    }
    count += observer.takeRecords().length;
    observer.disconnect();
    // three width changes: each also rewrites the points of the half and of its head (the head grows with the width);
    // a cell written again keeps its tabindex, role and aria-label (no clear before the write: the focus stays)
    expect(count).toBe(48);
  });

  /** One status cell of the class `dev`: the series of the panel target `q`, fresh for 400 ms after its sample. */
  const freshnessConfig: BindingConfig = {
    version: 4,
    freshness: '400ms',
    classes: { dev: { match: { key: 'key' }, status: 'q' } },
    overrides: {},
  };
  const sampleAt = (at: number, value = 1) =>
    toDataFrame({
      refId: 'q',
      fields: [
        { name: 'Time', type: FieldType.time, values: [at] },
        { name: 'Value', type: FieldType.number, values: [value], labels: { key: 'k' } },
      ],
    });
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

  it('a data update with a fresh status sample binds once: the clock causes no bind', async () => {
    const base = props({ id: 62 });
    const saved = { ...options, config: freshnessConfig, diagram };
    const view = render(
      <DrawioMapPanel {...base} options={saved} data={{ ...base.data, series: [sampleAt(Date.now())] }} />
    );
    await waitFor(() => expect(view.container.querySelector('[data-cell-id="a"]')).toBeTruthy());
    await nextFrame();
    const binds = work.binds;
    // The timers and the clock are under test control from here: the window below ends after the 400 ms deadline
    // of the new sample, so the tick of the clock is inside it. Animation frames stay real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    view.rerender(
      <DrawioMapPanel {...base} options={saved} data={{ ...base.data, series: [sampleAt(Date.now(), 2)] }} />
    );
    await nextFrame();
    expect(work.binds - binds).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(500));
    await nextFrame();
    // the clock ticked: the cell is stale now, and the tick caused no bind
    expect(view.container.querySelector('[data-cell-id="a"]')?.getAttribute('data-dmap-status')).toBe('stale');
    expect(work.binds - binds).toBe(1);
  });

  it('a stale cell and the stale-only problem icon take the Stale colour of the panel', async () => {
    const base = props({ id: 64 });
    const saved = { ...options, config: freshnessConfig, diagram, stale: { color: '#123456' } };
    const view = render(
      <DrawioMapPanel {...base} options={saved} data={{ ...base.data, series: [sampleAt(Date.now() - 1e6)] }} />
    );
    const cell = () => view.container.querySelector('[data-cell-id="a"]');
    await waitFor(() => expect(cell()?.getAttribute('data-dmap-status')).toBe('stale'));
    await nextFrame();
    // the status paint of the shape: its border
    expect(cell()!.querySelector('rect')!.style.stroke).toBe('rgb(18, 52, 86)');
    const icon = screen.getByTestId('dmap-problem-icon');
    expect(icon.getAttribute('data-dmap-severity')).toBe('stale');
    expect(icon.style.color).toBe('rgb(18, 52, 86)');
  });

  it('a status sample that is already stale on arrival shows stale in the first applier call', async () => {
    // Only Date is under test control: the panel reads the clock at mount and the test moves it by 450 ms at once.
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const base = props({ id: 63 });
    const saved = { ...options, config: freshnessConfig, diagram };
    // the first sample is far in the future: the clock of the panel is read at mount and no deadline moves it
    const view = render(
      <DrawioMapPanel {...base} options={saved} data={{ ...base.data, series: [sampleAt(Date.now() + 1e6)] }} />
    );
    const cell = () => view.container.querySelector('[data-cell-id="a"]');
    await waitFor(() => expect(cell()).toBeTruthy());
    await nextFrame();
    expect(screen.queryByTestId('dmap-problem-icon')).toBeNull();
    const applies = panelApplies();
    // 450 ms later a sample arrives whose deadline lies between the clock read at mount and now: the pass with
    // the stored clock would call it fresh, the correction runs before the applier's animation frame
    vi.setSystemTime(Date.now() + 450);
    view.rerender(
      <DrawioMapPanel {...base} options={saved} data={{ ...base.data, series: [sampleAt(Date.now() - 401)] }} />
    );
    await nextFrame();
    // the problem icon shows the stale cell
    const icon = screen.getByTestId('dmap-problem-icon');
    expect(icon.getAttribute('data-dmap-severity')).toBe('stale');
    expect(cell()?.getAttribute('data-dmap-status')).toBe('stale');
    expect(panelApplies()).toBe(applies + 1);
  });
});

describe('DrawioMapPanel bindings popup', () => {
  const inEditor = (id: number) => {
    locationService.partial({ editPanel: id });
    onTestFinished(() => act(() => locationService.partial({ editPanel: null })));
  };

  it('passes the save callback through the lazy popup and saves only on Apply', async () => {
    inEditor(1);
    const onOptionsChange = vi.fn();
    render(<DrawioMapPanel {...props({ onOptionsChange })} />);
    fireEvent.click(await screen.findByTestId('dmap-edit-bindings'));
    const code = await screen.findByTestId('code-editor');
    fireEvent.change(code, { target: { value: 'version: 4\nclasses: {}\n' } });
    expect(onOptionsChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onOptionsChange).toHaveBeenCalledTimes(1);
    expect(onOptionsChange.mock.calls[0][0].diagram).toEqual(options.diagram);
  });

  it('opens the split editor from the corner button with the saved config as YAML, and closes it', async () => {
    inEditor(1);
    render(<DrawioMapPanel {...props()} />);
    const button = await screen.findByTestId('dmap-edit-bindings');
    button.focus();
    fireEvent.click(button);
    const popup = await screen.findByTestId('dmap-bindings-popup');
    expect(popup.closest('[role="dialog"]')).not.toBeNull();
    expect((within(popup).getByTestId('code-editor') as HTMLTextAreaElement).value).toBe(writeYaml(demoConfig));
    expect(within(popup).getByTestId('dmap-popup-stage').querySelector('svg')).not.toBeNull();
    expect(within(popup).getByTestId('dmap-match-report')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('dmap-bindings-popup')).toBeNull();
    // the focus goes back to the button that opened the popup
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('dmap-edit-bindings')));
  });

  it('opens from the button of the options pane through the bus of its address', async () => {
    inEditor(1);
    render(<DrawioMapPanel {...props()} />);
    await screen.findByTestId('dmap-edit-bindings');
    act(() => {
      expect(requestOpen(currentAddress())).toBe(true);
    });
    expect(await screen.findByTestId('dmap-bindings-popup')).toBeTruthy();
  });

  it('closes on Escape', async () => {
    inEditor(1);
    render(<DrawioMapPanel {...props()} />);
    fireEvent.click(await screen.findByTestId('dmap-edit-bindings'));
    const popup = await screen.findByTestId('dmap-bindings-popup');
    fireEvent.keyDown(popup, { key: 'Escape' });
    expect(screen.queryByTestId('dmap-bindings-popup')).toBeNull();
  });

  it('keeps the draft on a refresh and drops the popup when the panel editor closes', async () => {
    inEditor(1);
    const view = render(<DrawioMapPanel {...props()} />);
    fireEvent.click(await screen.findByTestId('dmap-edit-bindings'));
    const code = (await screen.findByTestId('code-editor')) as HTMLTextAreaElement;
    const text = code.value;
    // new data and new saved options: the code box keeps its text
    view.rerender(
      <DrawioMapPanel
        {...props({ options: { ...options, config: withClass('router-cpu', { status: 'up' }) } })}
        data={{ ...props().data, series: demoSeries().slice(1) }}
      />
    );
    expect((screen.getByTestId('code-editor') as HTMLTextAreaElement).value).toBe(text);
    act(() => locationService.partial({ editPanel: null }));
    expect(screen.queryByTestId('dmap-bindings-popup')).toBeNull();
    expect(screen.queryByTestId('dmap-edit-bindings')).toBeNull();
  });

  it('closes the popup when the address changes, and listens at the new address', async () => {
    inEditor(1);
    render(<DrawioMapPanel {...props()} />);
    fireEvent.click(await screen.findByTestId('dmap-edit-bindings'));
    await screen.findByTestId('dmap-bindings-popup');
    // the same panel id in the editor of another dashboard
    act(() => locationService.push('/d/another-dashboard/x?editPanel=1'));
    onTestFinished(() => act(() => locationService.push('/')));
    await waitFor(() => expect(screen.queryByTestId('dmap-bindings-popup')).toBeNull());
    act(() => {
      expect(requestOpen(currentAddress())).toBe(true);
    });
    expect(await screen.findByTestId('dmap-bindings-popup')).toBeTruthy();
  });
});

describe('DrawioMapPanel deferred diagram', () => {
  const linkId = 'pg-link~isp-a:pppoe->rtr-a:wan1';
  // demo-l3 above the deferral limit, with one label that names the diagram
  const large = (label: string) =>
    svg.replace(/<svg([^>]*)>/, `<svg$1><desc>${'x'.repeat(DEFER_ABOVE)}</desc>`).replace('Local subnets', label);
  const diagram = (text: string) => ({ xml: '<mxfile/>', svg: text, hash: fnv1a(text), updatedAt: '' });
  const withUrl = (text: string, url: string) =>
    props({ options: { ...options, diagram: diagram(text), config: withClass('wan', { url }) } });
  /** One frame, then the timer of the deferred build. */
  const settle = () =>
    act(async () => {
      await new Promise((done) => requestAnimationFrame(() => done(undefined)));
      await new Promise((done) => setTimeout(done, 0));
    });
  const half = (c: HTMLElement) =>
    c.querySelector(`polyline.dmap-half[data-dmap-half="a2b"][data-dmap-cell="${linkId}"]`);
  const hasLabel = (c: HTMLElement, label: string) =>
    Array.from(c.querySelectorAll('[data-testid="dmap-stage"] text')).some((t) => t.textContent === label);
  const links = () => screen.getAllByTestId('dmap-card-link').map((l) => l.getAttribute('href'));
  const panel = () => screen.getByTestId('dmap-panel');

  /** What the DOM holds of a diagram: stage svg, labels, card links, legend entries. */
  const traces = (c: HTMLElement) => ({
    svg: c.querySelector('[data-testid="dmap-stage"] svg') !== null,
    cells: panel().getAttribute('data-dmap-cells'),
    pending: panel().getAttribute('data-dmap-pending'),
    labels: Array.from(c.querySelectorAll('text')).filter((t) => /diagram$/.test(t.textContent ?? '')).length,
    links: screen.queryAllByTestId('dmap-card-link').length,
    dialog: screen.queryByRole('dialog') !== null,
    legend: screen.queryAllByTestId('dmap-legend-entry').length,
  });

  it('shows nothing of the old diagram while the new one builds, then the new stage with its binding', async () => {
    const old = large('old-diagram');
    const fresh = large('new-diagram');
    const r = render(<DrawioMapPanel {...withUrl(old, 'https://example.org/old-diagram')} />);
    // before the first build: the same blank
    expect(traces(r.container)).toEqual({
      svg: false,
      cells: '0',
      pending: 'true',
      labels: 0,
      links: 0,
      dialog: false,
      legend: 0,
    });
    await settle();
    await waitFor(() => expect(half(r.container)).not.toBeNull());
    expect(panel().getAttribute('data-dmap-pending')).toBeNull();
    fireEvent.click(half(r.container)!);
    await screen.findByRole('dialog');
    expect(links()).toContain('https://example.org/old-diagram');
    const binds = work.binds;

    r.rerender(<DrawioMapPanel {...withUrl(fresh, 'https://example.org/new-diagram')} renderCounter={1} />);
    // the blank again: no stage, no label, no card, no link of either diagram
    expect(traces(r.container)).toEqual({
      svg: false,
      cells: '0',
      pending: 'true',
      labels: 0,
      links: 0,
      dialog: false,
      legend: 0,
    });
    expect(panel().getAttribute('data-dmap-hash')).toBe(fnv1a(fresh));
    expect(hasLabel(r.container, 'old-diagram')).toBe(false);

    await settle();
    await waitFor(() => expect(panel().getAttribute('data-dmap-pending')).toBeNull());
    expect(hasLabel(r.container, 'new-diagram')).toBe(true);
    expect(hasLabel(r.container, 'old-diagram')).toBe(false);
    expect(work.binds).toBe(binds + 2); // the empty stage, then the new one
    await waitFor(() => expect(half(r.container)).not.toBeNull());
    fireEvent.click(half(r.container)!);
    await screen.findByRole('dialog');
    expect(links()).toContain('https://example.org/new-diagram');
    expect(links()).not.toContain('https://example.org/old-diagram');
  });

  it('never shows a diagram whose build completes in the batch that requests the next one', async () => {
    const a = large('a-diagram');
    const b = large('b-diagram');
    const c = large('c-diagram');
    const r = render(<DrawioMapPanel {...withUrl(a, 'https://example.org/a')} />);
    await settle();
    await waitFor(() => expect(hasLabel(r.container, 'a-diagram')).toBe(true));
    r.rerender(<DrawioMapPanel {...withUrl(b, 'https://example.org/b')} renderCounter={1} />);
    await act(async () => {
      await new Promise((done) => requestAnimationFrame(() => done(undefined)));
      await new Promise((done) => setTimeout(done, 0));
      r.rerender(<DrawioMapPanel {...withUrl(c, 'https://example.org/c')} renderCounter={2} />);
    });
    expect(traces(r.container)).toEqual({
      svg: false,
      cells: '0',
      pending: 'true',
      labels: 0,
      links: 0,
      dialog: false,
      legend: 0,
    });
    expect(panel().getAttribute('data-dmap-hash')).toBe(fnv1a(c));
    await settle();
    await waitFor(() => expect(panel().getAttribute('data-dmap-pending')).toBeNull());
    expect(hasLabel(r.container, 'c-diagram')).toBe(true);
    expect(hasLabel(r.container, 'b-diagram')).toBe(false);
    await waitFor(() => expect(half(r.container)).not.toBeNull());
    fireEvent.click(half(r.container)!);
    await screen.findByRole('dialog');
    expect(links()).toContain('https://example.org/c');
  });

  it('shows a new large diagram whose saved hash equals the hash of the old one', async () => {
    const old = large('old-diagram');
    const fresh = large('new-diagram');
    const sameHash = (text: string) => ({ xml: '<mxfile/>', svg: text, hash: 'collision', updatedAt: '' });
    const at = (text: string) => props({ options: { ...options, diagram: sameHash(text) } });
    const r = render(<DrawioMapPanel {...at(old)} />);
    await settle();
    await waitFor(() => expect(hasLabel(r.container, 'old-diagram')).toBe(true));
    r.rerender(<DrawioMapPanel {...at(fresh)} renderCounter={1} />);
    expect(panel().getAttribute('data-dmap-pending')).toBe('true');
    expect(hasLabel(r.container, 'old-diagram')).toBe(false);
    await settle();
    await waitFor(() => expect(hasLabel(r.container, 'new-diagram')).toBe(true));
    expect(hasLabel(r.container, 'old-diagram')).toBe(false);
  });

  it('binds a config change for the same large diagram at once', async () => {
    const old = large('old-diagram');
    const r = render(<DrawioMapPanel {...withUrl(old, 'https://example.org/old-diagram')} />);
    await settle();
    await waitFor(() => expect(half(r.container)).not.toBeNull());
    const binds = work.binds;
    r.rerender(<DrawioMapPanel {...withUrl(old, 'https://example.org/new-url')} renderCounter={1} />);
    expect(panel().getAttribute('data-dmap-pending')).toBeNull();
    expect(work.binds).toBe(binds + 1);
    fireEvent.click(half(r.container)!);
    await screen.findByRole('dialog');
    expect(links()).toContain('https://example.org/new-url');
  });
});

it('AC12: unmeasured links add no view warning or link patch', async () => {
  const diagramSvg =
    '<svg xmlns="http://www.w3.org/2000/svg"><g data-cell-id="l" data-meta-bind="lan"><path d="M0 0L100 100" fill="none" pointer-events="stroke"/></g></svg>';
  const config: BindingConfig = {
    version: 4,
    freshness: '3x',
    overrides: {},
    classes: { lan: { match: { key: 'job' }, up: 'tx' } },
  };
  const { findByTestId } = render(
    <DrawioMapPanel
      {...props({
        options: { ...options, diagram: { ...options.diagram!, svg: diagramSvg, hash: fnv1a(diagramSvg) }, config },
      })}
    />
  );
  const wrapper = await findByTestId('dmap-panel');
  await waitFor(() => expect(wrapper.getAttribute('data-dmap-cells')).toBe('1'));
  expect(wrapper.getAttribute('data-dmap-problems')).toBe('0');
  expect(wrapper.getAttribute('data-dmap-patched')).toBe('0');
  expect(screen.queryByTestId('dmap-problem-icon')).toBeNull();
});
