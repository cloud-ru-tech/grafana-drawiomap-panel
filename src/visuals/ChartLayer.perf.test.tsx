import React, { Profiler } from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CoreApp,
  createTheme,
  dateTime,
  FieldType,
  LoadingState,
  type DataFrame,
  type DataQueryRequest,
  type PanelData,
} from '@grafana/data';
import { ChartLayer, chartUses } from './ChartLayer';
import { LAYOUT_EVENT, notifyLayout } from '../render/events';
import { buildCellIndex, mountSvg } from '../render/svgStage';
import { bindContextFor } from '../binding/context';
import { bind } from '../binding/bind';
import { validateConfig } from '../config/validate';
import { FOCUS_ACTIVE } from '../render/linkFocus';
import { LEGEND_ACTIVE, LEGEND_HIT, LEGEND_MEMBER } from '../legend/highlight';
import type { CardContext } from '../interact/cardModel';

vi.mock('@grafana/ui', () => ({
  useTheme2: () => createTheme(),
  useStyles2: (fn: any) => fn(createTheme()),
  Portal: ({ children }: any) => <div>{children}</div>,
  SeriesTable: () => <div />,
  Sparkline: () => <canvas data-testid="sparkline" />,
  BarGauge: () => <div />,
}));

/**
 * The cost of the chart regions on the hot paths, on a synthetic map with 10 chart regions in nested groups:
 * the layout reads of one pan or zoom frame (a viewBox write), and the region passes (the `getBBox` of a chart cell)
 * of a root class write (hover focus, legend highlight), of a hover switch, of a scroll and of a layout of the stage.
 */
const CHARTS = 10;
const BOX = { left: 30, top: 40, width: 400, height: 200 };
const T = [0, 60_000, 120_000];
const theme = createTheme();
const bindCtx = bindContextFor({ theme, replaceVariables: (s) => s, timeZone: 'utc', linkWidth: { min: 2, max: 10 } });

/** A padding of the svg in px: the viewBox maps into the content box, smaller than the box of the svg. */
let pad = 0;

/**
 * The screen CTM of a root svg per SVG 2 for `xMidYMid meet` or `xMidYMin meet` in BOX (less the padding): the
 * browser's answer. With no valid viewBox the browser applies none.
 */
function screenOf(root: SVGSVGElement) {
  const [x, y, w, h] = (root.getAttribute('viewBox') ?? '').split(/\s+/).map(Number);
  const [left, top, width, height] = [BOX.left + pad, BOX.top + pad, BOX.width - 2 * pad, BOX.height - 2 * pad];
  if (!(w > 0 && h > 0)) {
    return { a: 1, b: 0, c: 0, d: 1, e: left, f: top };
  }
  const k = Math.min(width / w, height / h);
  const yMin = (root.getAttribute('preserveAspectRatio') ?? '').includes('YMin');
  return {
    a: k,
    b: 0,
    c: 0,
    d: k,
    e: left + (width - w * k) / 2 - x * k,
    f: top + (yMin ? 0 : (height - h * k) / 2) - y * k,
  };
}

function mapStage() {
  const host = document.createElement('div');
  document.body.append(host);
  let body = '';
  for (let i = 0; i < CHARTS; i++) {
    body +=
      `<g data-layer="l${i % 2}" transform="translate(${i * 3} 0)"><g data-cell-id="c${i}" data-meta-bind="host" ` +
      `data-meta-key="node-${i}"><rect width="40" height="20"/></g></g>`;
  }
  body +=
    '<g data-cell-id="link"><path d="M 0 0 L 10 10"/></g><g data-cell-id="plain"><rect width="5" height="5"/></g>';
  const root = mountSvg(host, `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`);
  root.setAttribute('viewBox', '0 0 800 400');
  root.setAttribute('width', `${BOX.width}`);
  root.setAttribute('height', `${BOX.height}`);
  root.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  const cells = buildCellIndex(root);
  const reads = { layout: 0, bbox: 0, commits: 0 };
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  for (let i = 0; i < CHARTS; i++) {
    const shape = cells.get(`c${i}`)!.shape!;
    Object.assign(shape.parentElement!, { getCTM: () => identity });
    Object.assign(shape, {
      getCTM: () => identity,
      getBBox: () => {
        reads.bbox++;
        return { x: 0, y: 0, width: 40, height: 20 };
      },
      getBoundingClientRect: () => ({ left: 40, top: 50, right: 80, bottom: 70, width: 40, height: 20 }),
    });
  }
  const rect = () => ({ ...BOX, right: BOX.left + BOX.width, bottom: BOX.top + BOX.height });
  Object.assign(host, {
    getBoundingClientRect: () => {
      reads.layout++;
      return { left: 0, top: 0, right: 500, bottom: 300, width: 500, height: 300 };
    },
  });
  Object.assign(root, {
    getBoundingClientRect: () => {
      reads.layout++;
      return rect();
    },
    getScreenCTM: () => {
      reads.layout++;
      return screenOf(root);
    },
  });
  const validated = validateConfig({
    version: 4,
    classes: { host: { match: { key: 'job' }, chart: { kind: 'history', query: 'cpu', label: 'CPU' } } },
  });
  const series: DataFrame[] = Array.from({ length: CHARTS }, (_, i) => ({
    refId: 'cpu',
    length: 3,
    fields: [
      { name: 'Time', type: FieldType.time, config: {}, values: T },
      { name: 'Value', type: FieldType.number, config: {}, labels: { job: `node-${i}` }, values: [1, 2, 3] },
    ],
  }));
  const timeRange = { from: dateTime(0), to: dateTime(120_000), raw: { from: dateTime(0), to: dateTime(120_000) } };
  const request: DataQueryRequest = {
    requestId: 'demo',
    app: CoreApp.Dashboard,
    startTime: 120_000,
    range: timeRange,
    timezone: 'browser',
    scopedVars: {},
    interval: '1m',
    intervalMs: 60_000,
    targets: [{ refId: 'cpu' }],
  };
  const data: PanelData = { state: LoadingState.Done, series, timeRange, request };
  const bound = bind({ index: cells, validated, data, ctx: bindCtx });
  const ctx: CardContext = { theme, replaceVariables: (v) => v, index: cells };
  const view = render(
    <Profiler id="layer" onRender={() => reads.commits++}>
      <ChartLayer
        root={root}
        cells={cells}
        viewport={host}
        charts={chartUses(bound)}
        bound={bound}
        ctx={ctx}
        timeRange={timeRange}
      />
    </Profiler>
  );
  const plane = () => host.querySelector<HTMLElement>('[data-dmap-chart-layer] > div')!;
  return { host, root, cells, reads, view, plane };
}

type Stage = ReturnType<typeof mapStage>;
let open: Stage | undefined;
/** The clock of the plane: a test steps it by one frame (16 ms) between the viewBox writes of a gesture. */
let now = 0;
beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
  pad = 0;
  open?.view.unmount();
  open?.host.remove();
  open = undefined;
});

/** The plane transform that a read of the screen CTM gives: the screen CTM minus the box of the svg. */
function expectedPlane(root: SVGSVGElement) {
  const m = screenOf(root);
  return [m.a, m.b, m.c, m.d, m.e - BOX.left, m.f - BOX.top];
}
const planeOf = (s: Stage) =>
  s
    .plane()
    .style.transform.replace(/^matrix\(|\)$/g, '')
    .split(',')
    .map(Number);

describe('ChartLayer cost on the hot paths (10 chart regions)', () => {
  it('a pan or zoom frame reads no layout, and the plane stays where a read of the screen CTM puts it', async () => {
    const s = (open = mapStage());
    expect(s.host.querySelectorAll('[data-testid="dmap-chart"]')).toHaveLength(CHARTS);
    const frames: Array<[number, number, number, number]> = [];
    for (let i = 1; i <= 10; i++) {
      // a drag, then a wheel zoom around a point, as usePanZoom writes them
      frames.push(
        i <= 5 ? [-i * 7.5, i * 3.25, 800, 400] : [100 + i, 50 - i, 800 / (1 + i * 0.13), 400 / (1 + i * 0.13)]
      );
    }
    s.reads.bbox = 0;
    const perFrame: number[] = [];
    for (const [x, y, w, h] of frames) {
      now += 16;
      s.reads.layout = 0;
      await act(async () => {
        s.root.setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
      });
      perFrame.push(s.reads.layout);
      const got = planeOf(s);
      expectedPlane(s.root).forEach((v, k) => expect(got[k]).toBeCloseTo(v, 9));
    }
    console.info(`pan/zoom: layout reads per frame ${perFrame.join(' ')}, ${s.reads.bbox} region reads`);
    // the first frame of the gesture reads once (it repairs a read that went stale between gestures), the rest none
    expect(perFrame[0]).toBeGreaterThan(0);
    expect(perFrame.slice(1)).toEqual(frames.slice(1).map(() => 0));
    expect(s.reads.bbox).toBe(0);
    // a pause starts a new gesture: its first frame reads again
    now += 500;
    s.reads.layout = 0;
    await act(async () => {
      s.root.setAttribute('viewBox', '0 0 800 400');
    });
    expect(s.reads.layout).toBeGreaterThan(0);
    // a new alignment (a layout of the panel) reads the screen CTM again, and the frames after it follow it
    await act(async () => {
      s.root.setAttribute('preserveAspectRatio', 'xMidYMin meet');
    });
    expect(s.reads.layout).toBeGreaterThan(0);
    s.reads.layout = 0;
    now += 16;
    await act(async () => {
      s.root.setAttribute('viewBox', '10 20 300 400');
    });
    expect(s.reads.layout).toBe(0);
    const got = planeOf(s);
    expectedPlane(s.root).forEach((v, k) => expect(got[k]).toBeCloseTo(v, 9));
  });

  it('a root class write and a hover switch run no region pass', async () => {
    const s = (open = mapStage());
    const groups = (id: string) => s.cells.get(id)!.group;
    s.reads.bbox = 0;
    // focusCells adds the root class on each hover switch, also when the root has it
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        s.root.classList.add(FOCUS_ACTIVE);
      });
    }
    const focus = s.reads.bbox;
    // ten hover switches: the focus class, a focus layer under the root with copies, a near mark on a link
    s.reads.bbox = 0;
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        s.root.classList.toggle(FOCUS_ACTIVE, i % 2 === 0);
        const layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        s.root.append(layer);
        layer.setAttribute('transform', `translate(${i} 0)`);
        groups('link').setAttribute('class', i % 2 ? '' : 'dmap-near');
        groups('plain').setAttribute('style', `opacity: ${i % 2 ? 1 : 0.5}`);
        layer.remove();
      });
    }
    const hover = s.reads.bbox;
    // a legend highlight: the root and the groups of its cells get the legend classes
    s.reads.bbox = 0;
    await act(async () => {
      s.root.classList.add(LEGEND_ACTIVE);
      groups('c1').classList.add(LEGEND_MEMBER, LEGEND_HIT);
      groups('c2').classList.add(LEGEND_MEMBER);
    });
    await act(async () => {
      s.root.classList.remove(LEGEND_ACTIVE);
      groups('c1').classList.remove(LEGEND_MEMBER, LEGEND_HIT);
      groups('c2').classList.remove(LEGEND_MEMBER);
    });
    const legend = s.reads.bbox;
    console.info(`root class x10: ${focus} region passes; hover switch x10: ${hover}; legend on/off: ${legend}`);
    expect(focus).toBe(0);
    expect(hover).toBe(0);
    expect(legend).toBe(0);
  });

  it('still re-reads the regions under a change that can move, resize or hide them', async () => {
    const s = (open = mapStage());
    const layer0 = s.cells.get('c0')!.group.parentElement!;
    s.reads.bbox = 0;
    // an ancestor transform: the regions under it (c0 only)
    await act(async () => {
      layer0.setAttribute('transform', 'translate(5 5)');
    });
    expect(s.reads.bbox).toBe(1);
    // the shape itself
    s.reads.bbox = 0;
    await act(async () => {
      s.cells.get('c3')!.shape!.setAttribute('width', '50');
    });
    expect(s.reads.bbox).toBe(1);
    // a class that is not a mark of the panel, on the cell group
    s.reads.bbox = 0;
    await act(async () => {
      s.cells.get('c4')!.group.setAttribute('class', 'hidden-by-author');
    });
    expect(s.reads.bbox).toBe(1);
    // the root style (display) and a root class that is not a mark: every region
    s.reads.bbox = 0;
    await act(async () => {
      s.root.setAttribute('style', 'display: none');
    });
    expect(s.reads.bbox).toBe(CHARTS);
    expect(s.host.querySelectorAll('[data-testid="dmap-chart"]')).toHaveLength(0);
    s.reads.bbox = 0;
    await act(async () => {
      s.root.removeAttribute('style');
      s.root.classList.add('author-theme');
    });
    expect(s.reads.bbox).toBe(CHARTS);
    expect(s.host.querySelectorAll('[data-testid="dmap-chart"]')).toHaveLength(CHARTS);
  });

  it('reads the screen CTM on each frame where the viewBox model does not hold: a padding, no valid viewBox', async () => {
    pad = 6;
    const s = (open = mapStage());
    for (const vb of ['-20 10 800 400', '5 5 400 200']) {
      now += 16;
      s.reads.layout = 0;
      await act(async () => {
        s.root.setAttribute('viewBox', vb);
      });
      expect(s.reads.layout).toBeGreaterThan(0);
      const got = planeOf(s);
      expectedPlane(s.root).forEach((v, k) => expect(got[k]).toBeCloseTo(v, 9));
    }
    pad = 0;
    await act(async () => {
      s.root.setAttribute('width', `${BOX.width}`);
    });
    await act(async () => {
      s.root.setAttribute('viewBox', '0 0 0 0');
    });
    s.reads.layout = 0;
    now += 16;
    await act(async () => {
      s.root.setAttribute('viewBox', '0 0 800 400');
    });
    expect(s.reads.layout).toBeGreaterThan(0);
    const got = planeOf(s);
    expectedPlane(s.root).forEach((v, k) => expect(got[k]).toBeCloseTo(v, 9));
  });

  it('a class change on an ancestor of the panel re-reads every region, also to an empty class', async () => {
    const s = (open = mapStage());
    s.host.setAttribute('class', 'collapsed');
    await act(async () => undefined);
    s.reads.bbox = 0;
    await act(async () => {
      s.host.setAttribute('class', '');
    });
    expect(s.reads.bbox).toBe(CHARTS);
  });
  /** requestAnimationFrame that keeps the callbacks until `run`; cancelAnimationFrame drops one. */
  function frames() {
    const queue = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      queue.set(++id, cb);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((n) => void queue.delete(n));
    return {
      pending: () => queue.size,
      run: async () => {
        const list = [...queue.values()];
        queue.clear();
        await act(async () => list.forEach((cb) => cb(0)));
      },
    };
  }

  it('the scroll events of a frame run one region pass in the next frame, not one for each event', async () => {
    const s = (open = mapStage());
    const f = frames();
    s.reads.bbox = 0;
    // a wheel on the page: the document scrolls, and an element around the stage with it
    for (let i = 0; i < 5; i++) {
      document.dispatchEvent(new Event('scroll'));
      document.body.dispatchEvent(new Event('scroll'));
    }
    expect(s.reads.bbox).toBe(0);
    expect(f.pending()).toBe(1);
    await f.run();
    expect(s.reads.bbox).toBe(CHARTS);
    // the stage scrolls (a diagram larger than the panel)
    s.reads.bbox = 0;
    s.host.dispatchEvent(new Event('scroll'));
    expect(f.pending()).toBe(1);
    await f.run();
    expect(s.reads.bbox).toBe(CHARTS);
  });

  it('a scroll inside a card, the legend or another panel runs no region pass', async () => {
    const s = (open = mapStage());
    const f = frames();
    const other = document.createElement('div');
    document.body.append(other);
    const inside = document.createElement('div');
    s.host.append(inside);
    s.reads.bbox = 0;
    // scroll does not bubble: the capture listener of the window sees each one
    other.dispatchEvent(new Event('scroll'));
    inside.dispatchEvent(new Event('scroll'));
    expect(f.pending()).toBe(0);
    expect(s.reads.bbox).toBe(0);
    other.remove();
  });

  it('a pending pass of a scroll does not run after the unmount', async () => {
    const s = (open = mapStage());
    const f = frames();
    document.dispatchEvent(new Event('scroll'));
    expect(f.pending()).toBe(1);
    s.view.unmount();
    expect(f.pending()).toBe(0);
  });

  it('a live step of a gesture runs no region pass; the layouts of a frame run one pass in the next frame', async () => {
    const s = (open = mapStage());
    const f = frames();
    // The first layout of the panel. The first pass after a render of the regions gives each one its state again:
    // React calls the region functions once to see that nothing changed, and renders no chart. The profiler counts it.
    notifyLayout(s.root, false);
    await f.run();
    s.reads.bbox = 0;
    s.reads.commits = 0;
    // a drag: useStageLayout `live` writes the view box and tells the root, once for each pointer move
    for (let i = 1; i <= 5; i++) {
      now += 16;
      await act(async () => {
        s.root.setAttribute('viewBox', `${-i * 7.5} ${i * 3.25} 800 400`);
        notifyLayout(s.root, true);
      });
    }
    expect(f.pending()).toBe(0);
    expect(s.reads.bbox).toBe(0);
    // the gesture commits its view, and the panel gets a new size and a new zoom option in the same frame
    await act(async () => {
      notifyLayout(s.root, false);
      notifyLayout(s.root, false);
      // an event with no detail counts as a settled layout
      s.root.dispatchEvent(new Event(LAYOUT_EVENT));
      // a scroll of the page in the same frame shares the pass
      document.dispatchEvent(new Event('scroll'));
    });
    expect(s.reads.bbox).toBe(0);
    expect(f.pending()).toBe(1);
    await f.run();
    expect(s.reads.bbox).toBe(CHARTS);
    expect(f.pending()).toBe(0);
    // the regions stay where they are: the gesture and the pass render nothing
    expect(s.reads.commits).toBe(0);
    expect(s.host.querySelectorAll('[data-testid="dmap-chart"]')).toHaveLength(CHARTS);
  });

  it('a layout of the stage hides the chart of a cell that left the view and shows it again, one render each', async () => {
    const s = (open = mapStage());
    const f = frames();
    const shape = s.cells.get('c2')!.shape!;
    const chart = () => s.host.querySelector('[data-dmap-chart="c2"] [data-testid="dmap-chart"]');
    // the new view puts the cell right of the panel
    Object.assign(shape, {
      getBoundingClientRect: () => ({ left: 900, top: 50, right: 940, bottom: 70, width: 40, height: 20 }),
    });
    s.reads.commits = 0;
    notifyLayout(s.root, false);
    await f.run();
    expect(chart()).toBeNull();
    expect(s.host.querySelectorAll('[data-testid="dmap-chart"]')).toHaveLength(CHARTS - 1);
    expect(s.reads.commits).toBe(1);
    Object.assign(shape, {
      getBoundingClientRect: () => ({ left: 40, top: 50, right: 80, bottom: 70, width: 40, height: 20 }),
    });
    notifyLayout(s.root, false);
    await f.run();
    expect(chart()).not.toBeNull();
    expect(s.reads.commits).toBe(2);
  });

  it('a pending pass of a layout does not run after the unmount, and a later layout asks for none', async () => {
    const s = (open = mapStage());
    const f = frames();
    notifyLayout(s.root, false);
    expect(f.pending()).toBe(1);
    s.view.unmount();
    expect(f.pending()).toBe(0);
    notifyLayout(s.root, false);
    expect(f.pending()).toBe(0);
  });

  it('a pass reads every region before it writes the first one', async () => {
    const s = (open = mapStage());
    const regions = [...s.host.querySelectorAll<HTMLElement>('[data-dmap-chart]')];
    expect(regions).toHaveLength(CHARTS);
    const log: string[] = [];
    // every shape gets a new box: the pass writes the size of each region
    for (let i = 0; i < CHARTS; i++) {
      const shape = s.cells.get(`c${i}`)!.shape!;
      Object.assign(shape, {
        getBBox: () => {
          log.push('read');
          return { x: 0, y: 0, width: 60, height: 30 };
        },
        getBoundingClientRect: () => {
          log.push('read');
          return { left: 40, top: 50, right: 100, bottom: 80, width: 60, height: 30 };
        },
      });
    }
    const styles = new Set(regions.map((region) => region.style));
    const setProperty = CSSStyleDeclaration.prototype.setProperty;
    vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty').mockImplementation(function (
      this: CSSStyleDeclaration,
      ...args: Parameters<typeof setProperty>
    ) {
      if (styles.has(this)) {
        log.push('write');
      }
      return setProperty.apply(this, args);
    });
    const f = frames();
    document.dispatchEvent(new Event('scroll'));
    await f.run();
    const firstWrite = log.indexOf('write');
    expect(log.filter((entry) => entry === 'read').length).toBeGreaterThanOrEqual(CHARTS);
    expect(log.filter((entry) => entry === 'write').length).toBeGreaterThanOrEqual(CHARTS);
    // a read after a write would force a layout for each region
    expect(log.slice(firstWrite)).not.toContain('read');
    expect(regions[0].style.width).toBe('60px');
  });

  it('an intersection entry runs only the region of its shape', async () => {
    let report: IntersectionObserverCallback | undefined;
    class Observer {
      constructor(callback: IntersectionObserverCallback) {
        report = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', Observer);
    try {
      const s = (open = mapStage());
      const entry = (id: string, isIntersecting: boolean) =>
        ({ target: s.cells.get(id)!.shape!, isIntersecting }) as unknown as IntersectionObserverEntry;
      const chart = (id: string) => s.host.querySelector(`[data-dmap-chart="${id}"] [data-testid="dmap-chart"]`);
      // the browser reports every shape once after the observe
      await act(async () =>
        report!(
          Array.from({ length: CHARTS }, (_, i) => entry(`c${i}`, true)),
          {} as IntersectionObserver
        )
      );
      expect(s.host.querySelectorAll('[data-testid="dmap-chart"]')).toHaveLength(CHARTS);
      s.reads.bbox = 0;
      await act(async () => report!([entry('c3', false)], {} as IntersectionObserver));
      expect(s.reads.bbox).toBe(1);
      expect(chart('c3')).toBeNull();
      expect(chart('c4')).not.toBeNull();
      s.reads.bbox = 0;
      await act(async () => report!([entry('c3', true), entry('c7', true)], {} as IntersectionObserver));
      expect(s.reads.bbox).toBe(2);
      expect(chart('c3')).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
