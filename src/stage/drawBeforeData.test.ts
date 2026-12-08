import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoadingState, type PanelData } from '@grafana/data';
import { beforeFirstResult, drawBeforeData } from './drawBeforeData';
import { fakeDashboard, FakeNode, FakePanel, FakeRunner, FakeTransformer, setSceneContext } from './testScene';

const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
/** The model that the migration callbacks get: the options object of the scene panel. */
const modelOf = (panel: FakePanel) => ({ id: 1, type: 'cloudru-drawiomap-panel', options: panel.state.options });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  // no wait may stay behind: the last timer scan is about 1 s after the call
  vi.advanceTimersByTime(2000);
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  setSceneContext(undefined);
});

describe('drawBeforeData', () => {
  it('opens the gate of the outer provider of our panel and renders the panel again', () => {
    const { root, panel, transformer, runner } = fakeDashboard();
    setSceneContext(root);
    drawBeforeData(modelOf(panel));
    expect(own(transformer, 'isDataReadyToDisplay')).toBe(true);
    expect(transformer.isDataReadyToDisplay()).toBe(true);
    expect(panel.renders).toBe(1);
    // the runner, its state, the prototype and the queries do not change
    expect(own(runner, 'isDataReadyToDisplay')).toBe(false);
    expect(runner.isDataReadyToDisplay()).toBe(false);
    expect(runner.state).toEqual({ queries: [{ refId: 'A' }] });
    expect(runner.runs).toBe(0);
    expect(
      new FakeTransformer({ transformations: [], $data: new FakeRunner({ queries: [] }) }).isDataReadyToDisplay()
    ).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('opens each panel of this plugin one time, with the option on when not set', () => {
    const { root, panel, transformer } = fakeDashboard({ drawBeforeData: true });
    const second = fakeDashboard({});
    (root.state.body as FakeNode).setState({
      children: [...((root.state.body as FakeNode).state.children as []), second.item],
    });
    setSceneContext(root);
    drawBeforeData(modelOf(panel));
    const gate = transformer.isDataReadyToDisplay;
    drawBeforeData(modelOf(panel));
    drawBeforeData(modelOf(second.panel));
    vi.advanceTimersByTime(2000);
    expect(transformer.isDataReadyToDisplay).toBe(gate);
    expect(panel.renders).toBe(1);
    expect(second.panel.renders).toBe(1);
    expect(second.transformer.isDataReadyToDisplay()).toBe(true);
  });

  it('opens a query runner that is the outer provider', () => {
    const runner = new FakeRunner({ queries: [] });
    const panel = new FakePanel({ pluginId: 'cloudru-drawiomap-panel', options: {}, $data: runner });
    setSceneContext(new FakeNode({ body: panel }));
    drawBeforeData(modelOf(panel));
    expect(runner.isDataReadyToDisplay()).toBe(true);
    expect(panel.renders).toBe(1);
  });

  it('does nothing when the option is off', () => {
    const { root, panel, transformer } = fakeDashboard({ drawBeforeData: false });
    setSceneContext(root);
    drawBeforeData(modelOf(panel));
    // the model is on, the scene panel is off (the option changed in the editor)
    drawBeforeData({ options: {} });
    expect(own(transformer, 'isDataReadyToDisplay')).toBe(false);
    expect(panel.renders).toBe(0);
  });

  it('does nothing when the gate is open: the panel shows its data', () => {
    const { root, panel, transformer, runner } = fakeDashboard();
    runner.ready = true;
    setSceneContext(root);
    drawBeforeData(modelOf(panel));
    expect(own(transformer, 'isDataReadyToDisplay')).toBe(false);
    expect(panel.renders).toBe(0);
  });

  it('skips a panel of another plugin and a provider that is not its own', () => {
    const other = fakeDashboard({}, 'timeseries');
    setSceneContext(other.root);
    drawBeforeData(modelOf(other.panel));
    expect(own(other.transformer, 'isDataReadyToDisplay')).toBe(false);

    // a shared provider: the parent is another object
    const { root, panel, transformer } = fakeDashboard();
    transformer.parent = root;
    setSceneContext(root);
    drawBeforeData(modelOf(panel));
    expect(own(transformer, 'isDataReadyToDisplay')).toBe(false);
    expect(panel.renders).toBe(0);
  });

  it('skips providers of an unknown shape', () => {
    const shapes: Array<() => FakeNode | object | undefined> = [
      // no provider: the panel uses the data of a parent
      () => undefined,
      // the provider of the panel editor: a reference to the provider of another panel
      () => Object.assign(new FakeNode({ source: {} }), { isDataReadyToDisplay: () => false }),
      // a transformer with no source of its own
      () => {
        const t = new FakeTransformer({ transformations: [], $data: new FakeRunner({ queries: [] }) });
        (t.state.$data as FakeNode).parent = undefined;
        return t;
      },
      // a provider with an own gate already (not ours)
      () => {
        const r = new FakeRunner({ queries: [] });
        Object.defineProperty(r, 'isDataReadyToDisplay', { value: () => false });
        return r;
      },
      // an object that cannot take a new property
      () => Object.preventExtensions(new FakeRunner({ queries: [] })),
      // no gate method
      () => new FakeNode({ queries: [] }),
    ];
    for (const shape of shapes) {
      const provider = shape();
      const panel = new FakePanel({ pluginId: 'cloudru-drawiomap-panel', options: {}, $data: provider });
      setSceneContext(new FakeNode({ body: panel }));
      expect(() => drawBeforeData(modelOf(panel))).not.toThrow();
      expect(panel.renders).toBe(0);
    }
  });

  it('does nothing and does not throw for an unexpected model or root', () => {
    const { root, panel, transformer } = fakeDashboard();
    for (const model of [undefined, null, 1, {}, { options: null }, { options: 'x' }]) {
      setSceneContext(root);
      expect(() => drawBeforeData(model)).not.toThrow();
    }
    expect(own(transformer, 'isDataReadyToDisplay')).toBe(false);
    // a root with no setState, or not an object
    for (const value of [{ state: { body: panel } }, 'scene', 42]) {
      setSceneContext(value);
      expect(() => drawBeforeData(modelOf(panel))).not.toThrow();
    }
    expect(panel.renders).toBe(0);
    // a panel with no forceRender
    const plain = new FakeNode({ pluginId: 'cloudru-drawiomap-panel', options: {}, $data: transformer });
    setSceneContext(new FakeNode({ body: plain }));
    expect(() => drawBeforeData({ options: plain.state.options })).not.toThrow();
    expect(own(transformer, 'isDataReadyToDisplay')).toBe(false);
  });

  it('waits when the global is not set, then scans again on a timer', () => {
    const { root, panel, transformer } = fakeDashboard();
    drawBeforeData(modelOf(panel));
    expect(own(transformer, 'isDataReadyToDisplay')).toBe(false);
    // the dashboard scene activates after its panels
    setSceneContext(root);
    vi.advanceTimersByTime(0);
    expect(transformer.isDataReadyToDisplay()).toBe(true);
    expect(panel.renders).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts only the timer scans: the calls of many panels in one tick do not end the wait', () => {
    const { root, panel } = fakeDashboard();
    drawBeforeData(modelOf(panel));
    for (let i = 0; i < 30; i++) {
      drawBeforeData({ options: {} });
    }
    setSceneContext(root);
    vi.advanceTimersByTime(0);
    expect(panel.renders).toBe(1);
  });

  it('walks the scene once for the calls of many panels in one turn, not once per panel', async () => {
    const dashboards = Array.from({ length: 30 }, () => fakeDashboard());
    const root = new FakeNode({ children: dashboards.map((d) => d.root) });
    const walk = vi.spyOn(root, 'forEachChild');
    setSceneContext(root);
    dashboards.forEach((d) => drawBeforeData(modelOf(d.panel)));
    // the first call walks and opens every panel of the scene; the other calls of the turn reuse its walk
    expect(walk).toHaveBeenCalledTimes(1);
    expect(dashboards.every((d) => d.panel.renders === 1)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    // the next turn walks again
    await Promise.resolve();
    drawBeforeData(modelOf(dashboards[0].panel));
    expect(walk).toHaveBeenCalledTimes(2);
    expect(dashboards.every((d) => d.panel.renders === 1)).toBe(true);
  });

  it('waits for the timer scan when the walk of the turn does not hold the panel', () => {
    const { root, grid, panel } = fakeDashboard();
    const late = fakeDashboard();
    setSceneContext(root);
    drawBeforeData(modelOf(panel));
    // the panel comes into the same scene later in the turn: the walk of the turn does not hold it
    grid.setState({ children: [...(grid.state.children as []), late.item] });
    late.item.parent = grid;
    drawBeforeData(modelOf(late.panel));
    expect(late.panel.renders).toBe(0);
    vi.advanceTimersByTime(0);
    expect(late.panel.renders).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shares one timer scan for the panels that wait for the scene', () => {
    const dashboards = Array.from({ length: 30 }, () => fakeDashboard());
    const root = new FakeNode({ children: dashboards.map((d) => d.root) });
    const walk = vi.spyOn(root, 'forEachChild');
    dashboards.forEach((d) => drawBeforeData(modelOf(d.panel)));
    expect(vi.getTimerCount()).toBe(1);
    setSceneContext(root);
    vi.advanceTimersByTime(0);
    expect(walk).toHaveBeenCalledTimes(1);
    expect(dashboards.every((d) => d.panel.renders === 1)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits while the global is the scene of the previous dashboard', () => {
    const previous = fakeDashboard();
    const { root, panel } = fakeDashboard();
    setSceneContext(previous.root);
    drawBeforeData(modelOf(panel));
    vi.advanceTimersByTime(100);
    expect(panel.renders).toBe(0);
    setSceneContext(root);
    vi.advanceTimersByTime(500);
    expect(panel.renders).toBe(1);
    // the slow panel of the previous dashboard stays as it is: the call was not for its scene
    expect(previous.panel.renders).toBe(0);
    expect(own(previous.transformer, 'isDataReadyToDisplay')).toBe(false);
  });

  it('stops to wait after about 1 s, or when a new root does not hold the panel', () => {
    const { panel } = fakeDashboard();
    const staleDashboard = fakeDashboard();
    const stale = staleDashboard.root;
    const walk = vi.spyOn(stale, 'forEachChild');
    setSceneContext(stale);
    drawBeforeData(modelOf(panel));
    vi.advanceTimersByTime(1100);
    expect(vi.getTimerCount()).toBe(0);
    // the first scan and some timer scans, not more
    expect(walk.mock.calls.length).toBeGreaterThan(2);
    expect(walk.mock.calls.length).toBeLessThan(10);

    // no scan touched the panels of the root that does not hold the waiting panel
    expect(staleDashboard.panel.renders).toBe(0);
    expect(own(staleDashboard.transformer, 'isDataReadyToDisplay')).toBe(false);

    // a new, unrelated root: the retry ends the wait and does not touch its panels
    drawBeforeData(modelOf(panel));
    const unrelated = fakeDashboard();
    setSceneContext(unrelated.root);
    vi.advanceTimersByTime(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(panel.renders).toBe(0);
    expect(unrelated.panel.renders).toBe(0);
    expect(own(unrelated.transformer, 'isDataReadyToDisplay')).toBe(false);
  });

  it('isolates errors: a throwing getter skips its object, the other panels open', () => {
    const good = fakeDashboard();
    const bad = new FakePanel({ pluginId: 'cloudru-drawiomap-panel', options: {} });
    Object.defineProperty(bad.state, '$data', {
      get() {
        throw new Error('getter');
      },
    });
    class ThrowingRunner extends FakeRunner {
      isDataReadyToDisplay(): boolean {
        throw new Error('gate');
      }
    }
    const badGate = new FakePanel({
      pluginId: 'cloudru-drawiomap-panel',
      options: {},
      $data: new ThrowingRunner({ queries: [] }),
    });
    const badChildren = new FakeNode({});
    badChildren.forEachChild = () => {
      throw new Error('children');
    };
    const root = new FakeNode({ children: [bad, badGate, badChildren, good.root] });
    setSceneContext(root);
    expect(() => drawBeforeData(modelOf(good.panel))).not.toThrow();
    expect(good.panel.renders).toBe(1);
    expect(bad.renders).toBe(0);
    expect(badGate.renders).toBe(0);

    // a global whose read throws
    Object.defineProperty(window, '__grafanaSceneContext', {
      configurable: true,
      get() {
        throw new Error('global');
      },
    });
    expect(() => drawBeforeData(modelOf(good.panel))).not.toThrow();
    delete (window as { __grafanaSceneContext?: unknown }).__grafanaSceneContext;
  });

  it('ends on a cycle', () => {
    const { root, grid, panel } = fakeDashboard();
    grid.state.loop = root;
    setSceneContext(root);
    drawBeforeData(modelOf(panel));
    expect(panel.renders).toBe(1);
  });

  it('does not go deeper than the depth limit', () => {
    const { root, panel } = fakeDashboard();
    let deep = new FakeNode({ body: root });
    for (let i = 0; i < 100; i++) {
      deep = new FakeNode({ body: deep });
    }
    setSceneContext(deep);
    expect(() => drawBeforeData(modelOf(panel))).not.toThrow();
    expect(panel.renders).toBe(0);
  });
});

describe('beforeFirstResult', () => {
  // the `emptyPanelData` of scenes: state Done, no request, no series
  const placeholder = (): PanelData => ({ state: LoadingState.Done, series: [], timeRange: undefined as never });

  afterEach(() => {
    setSceneContext(undefined);
  });

  it('gives a not-started copy of the placeholder for a panel that it opened, the same copy for the same data', () => {
    const { root, panel } = fakeDashboard();
    setSceneContext(root);
    drawBeforeData(modelOf(panel));
    const data = placeholder();
    const copy = beforeFirstResult(panel.onOptionsChange, data);
    expect(copy).not.toBe(data);
    expect(copy).toEqual({ ...data, state: LoadingState.NotStarted });
    expect(data.state).toBe(LoadingState.Done);
    expect(beforeFirstResult(panel.onOptionsChange, data)).toBe(copy);
  });

  it('ends the wait at the first data that is not the placeholder', () => {
    const { root, panel } = fakeDashboard();
    setSceneContext(root);
    drawBeforeData(modelOf(panel));
    // the Loading data of Grafana (after 200 ms) has the request
    const loading = { ...placeholder(), state: LoadingState.Loading, request: { targets: [] } as never };
    expect(beforeFirstResult(panel.onOptionsChange, loading)).toBe(loading);
    // a cancel then gives Done with that request, or (in the first 200 ms) the placeholder: both read as they are
    const data = placeholder();
    expect(beforeFirstResult(panel.onOptionsChange, data)).toBe(data);
  });

  it('does not mark a panel with no query, with the option off, or that it did not open', () => {
    const noQuery = new FakePanel({
      pluginId: 'cloudru-drawiomap-panel',
      options: {},
      $data: new FakeRunner({ queries: [] }),
    });
    const off = fakeDashboard({ drawBeforeData: false });
    const open = fakeDashboard();
    open.runner.ready = true;
    setSceneContext(new FakeNode({ children: [noQuery, off.root, open.root] }));
    drawBeforeData(modelOf(noQuery));
    drawBeforeData(modelOf(open.panel));
    // the panel with no query opens and shows "no data" at once
    expect(noQuery.renders).toBe(1);
    const data = placeholder();
    for (const key of [noQuery.onOptionsChange, off.panel.onOptionsChange, open.panel.onOptionsChange, undefined]) {
      expect(beforeFirstResult(key, data)).toBe(data);
    }
  });

  it('does not open or mark a panel whose queries are all hidden; a panel with one shown query waits', () => {
    const hidden = fakeDashboard();
    hidden.runner.setState({ queries: [{ refId: 'A', hide: true }] });
    const mixed = fakeDashboard();
    mixed.runner.setState({ queries: [{ refId: 'A', hide: true }, { refId: 'B' }] });
    setSceneContext(new FakeNode({ children: [hidden.root, mixed.root] }));
    drawBeforeData(modelOf(hidden.panel));
    // the gate of the hidden-only panel stays as Grafana has it: no data comes to wait for
    expect(hidden.panel.renders).toBe(0);
    expect(own(hidden.transformer, 'isDataReadyToDisplay')).toBe(false);
    expect(mixed.panel.renders).toBe(1);
    expect(own(mixed.transformer, 'isDataReadyToDisplay')).toBe(true);
    const data = placeholder();
    expect(beforeFirstResult(hidden.panel.onOptionsChange, data)).toBe(data);
    expect(beforeFirstResult(mixed.panel.onOptionsChange, data).state).toBe(LoadingState.NotStarted);
  });

  it('does not open a panel whose component it could not tell apart', () => {
    const { root, panel, transformer } = fakeDashboard();
    (panel as { onOptionsChange: unknown }).onOptionsChange = undefined;
    setSceneContext(root);
    drawBeforeData(modelOf(panel));
    expect(own(transformer, 'isDataReadyToDisplay')).toBe(false);
    expect(panel.renders).toBe(0);
  });
});
