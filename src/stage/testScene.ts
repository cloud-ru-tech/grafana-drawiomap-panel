import { drawBeforeData } from './drawBeforeData';

/*
 * For tests only: fake scene objects with the shape of the Grafana scenes classes that `hostScene.ts` and
 * `drawBeforeData.ts` read. A child in the state gets its parent, as in scenes.
 */

export class FakeNode {
  parent?: FakeNode;
  constructor(public state: Record<string, unknown>) {
    this.forEachChild((child) => (child.parent = this));
  }
  setState(state: Record<string, unknown>) {
    this.state = { ...this.state, ...state };
  }
  forEachChild(visit: (child: FakeNode) => void) {
    for (const value of Object.values(this.state)) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item instanceof FakeNode) {
          visit(item);
        }
      }
    }
  }
  subscribeToState() {
    return { unsubscribe() {} };
  }
}

/** A query runner: ready from its first result that is not Loading. */
export class FakeRunner extends FakeNode {
  ready = false;
  runs = 0;
  isDataReadyToDisplay() {
    return this.ready;
  }
  runQueries() {
    this.runs++;
  }
}

/** A transformer: asks its source. */
export class FakeTransformer extends FakeNode {
  isDataReadyToDisplay(): boolean {
    return (this.state.$data as FakeRunner).isDataReadyToDisplay();
  }
}

export class FakePanel extends FakeNode {
  renders = 0;
  /** A class field, as in scenes: one function for each panel, the key of `beforeFirstResult`. */
  onOptionsChange = () => {};
  forceRender() {
    this.renders++;
  }
}

/** The scene of a dashboard with one panel of this plugin, as Grafana 12 and 13 build it: root > grid > item > panel. */
export function fakeDashboard(options: Record<string, unknown> = {}, pluginId = 'cloudru-drawiomap-panel') {
  const runner = new FakeRunner({ queries: [{ refId: 'A' }] });
  const transformer = new FakeTransformer({ transformations: [], $data: runner });
  const panel = new FakePanel({ key: 'panel-1', pluginId, options, $data: transformer });
  const item = new FakeNode({ body: panel, x: 0, y: 0, width: 12, height: 8 });
  const grid = new FakeNode({ children: [item] });
  const root = new FakeNode({ body: grid });
  return { root, grid, item, panel, transformer, runner };
}

export function setSceneContext(root: unknown) {
  (window as { __grafanaSceneContext?: unknown }).__grafanaSceneContext = root;
}

/**
 * Opens the gate of a fake panel with a query through `drawBeforeData` and gives its key (the prop
 * `onOptionsChange`): `beforeFirstResult(key, placeholder)` then gives the not-started copy until the first result.
 */
export function openedPanelKey(): () => void {
  const { root, panel } = fakeDashboard();
  const before = (window as { __grafanaSceneContext?: unknown }).__grafanaSceneContext;
  setSceneContext(root);
  drawBeforeData({ options: panel.state.options });
  setSceneContext(before);
  return panel.onOptionsChange;
}
