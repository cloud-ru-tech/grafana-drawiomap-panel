import { LoadingState, type PanelData } from '@grafana/data';
import pluginJson from '../plugin.json';
import { isNode, sceneRoot, type SceneNode, walkScene } from './hostScene';

/*
 * Draw before data (the panel option `drawBeforeData`, on when not set).
 *
 * Grafana scenes mount the component of a panel only when the data provider of the panel returns true from
 * `isDataReadyToDisplay()`. The query runner returns true from its first result that is not Loading, so before that
 * the panel area is empty. To draw the diagram before the first result, this module finds the scene panels of this
 * plugin in the dashboard scene (`hostScene.ts`, not a public API) and gives the outer data provider of each panel
 * its own `isDataReadyToDisplay` that returns true. Then it makes the panel render again. The panel then gets
 * the empty data of scenes (state Done, no series, no request) until the first result. That data is also what a panel
 * with no queries gets, so it does not tell "not yet" by itself: `beforeFirstResult` marks it as not started only for
 * a panel that this module opened and that has not had a result yet.
 *
 * Rules that keep today's behaviour when the host is different:
 * - It changes only the provider object of our own panel: no prototype, no shared provider, no query, no state. The
 *   runner flag `_hasFetchedData` stays as it is: the runner uses it to start a query when the panel width is known,
 *   and the dashboard counts a change to it as a change to save.
 * - It checks the shape of each object first, and it catches every error. Any other shape: it does nothing.
 *
 * Grafana gives a panel plugin no hook that gets its scene panel. The callbacks of `setMigrationHandler` run for each
 * panel when the plugin loads, before the gate opens: `module.ts` calls `drawBeforeData` from them. When the plugin
 * module is in the cache, the scene panel activates before the dashboard scene (React activates the children first):
 * the global then is not set, or it is still the scene of the previous dashboard. So the panel waits, and the scan
 * runs again on a timer, about 1 s at most.
 *
 * A dashboard with many panels of this plugin calls once for each panel, often in one turn. Each call scans at once,
 * but the calls of one turn share the walk of the scene (per root), and all the waiting panels share one timer. So N
 * panels cost one walk in a turn, not N. A panel that the walk of the turn does not hold waits for the timer scan,
 * which walks the scene again.
 */

interface ScenePanel extends SceneNode {
  forceRender: () => void;
  /** Scenes pass this function of the scene panel to the panel component as the prop `onOptionsChange`. */
  onOptionsChange: unknown;
}

interface DataProvider extends SceneNode {
  isDataReadyToDisplay: () => boolean;
}

/** The delays in ms before each timer scan: about 1 s in total. */
const RETRY_MS = [0, 16, 48, 96, 160, 240, 400];

const openGate = () => true;

/** The providers that this module changed. */
const patched = new WeakSet<object>();
/**
 * The panels whose gate this module opened, with a query, before their first result: the `onOptionsChange` function
 * of the scene panel. Scenes set it once for each scene panel (a class field), and the panel component gets it as a
 * prop. The options object is not a key: scenes replace it with the options with defaults when the plugin loads.
 */
const awaiting = new WeakSet<object>();
/** The not-started copy of each placeholder data object, so the same input gives the same object. */
const notStarted = new WeakMap<PanelData, PanelData>();
/** The panels that wait for the scene: the options object of the panel model, the root at the first call, the scans. */
const waiting = new Map<object, { root: SceneNode | undefined; scans: number }>();
let timer: ReturnType<typeof setTimeout> | undefined;
/** The walk of the scene in this turn: the root, the scene panels of this plugin and their options objects. */
let walked: SceneWalk | undefined;

interface SceneWalk {
  root: SceneNode;
  panels: ScenePanel[];
  found: Set<unknown>;
}

const isOff = (options: unknown): boolean =>
  (options as { drawBeforeData?: boolean } | undefined)?.drawBeforeData === false;

/**
 * Opens the readiness gate of the scene panels of this plugin, now or a bit later. `panel` is the panel model that
 * the migration callbacks get. Its options object is the options object of its scene panel: that finds the panel.
 * Does not throw.
 */
export function drawBeforeData(panel: unknown): void {
  try {
    const options = (panel as { options?: unknown } | null | undefined)?.options;
    if (!options || typeof options !== 'object' || isOff(options)) {
      return;
    }
    if (!waiting.has(options)) {
      waiting.set(options, { root: sceneRoot(), scans: 0 });
    }
    scan(false);
  } catch {
    // today's behaviour
  }
}

/** The scene panels of this plugin under `root`, and their options objects. */
function walkPanels(root: SceneNode): SceneWalk {
  const panels: ScenePanel[] = [];
  const found = new Set<unknown>();
  walkScene(root, (node) => {
    if (node.state.pluginId !== pluginJson.id || typeof (node as ScenePanel).forceRender !== 'function') {
      return;
    }
    found.add(node.state.options);
    panels.push(node as ScenePanel);
    // a scene panel holds no other panel
    return 'skip';
  });
  return { root, panels, found };
}

/** The walk of `root` in this turn: the first call of the turn walks, the other calls of the turn reuse it. */
function walkOfTurn(root: SceneNode): SceneWalk {
  if (walked?.root !== root) {
    if (!walked) {
      void Promise.resolve().then(() => (walked = undefined));
    }
    walked = walkPanels(root);
  }
  return walked;
}

/**
 * Opens the gate of each panel of this plugin in the scene, but only when the scene holds a waiting panel: the global
 * can still be the scene of the previous dashboard, or a new scene that does not hold the panel. A waiting panel stops
 * to wait when the scan finds it, when the scan finds a new root that does not hold it, or after the last timer scan.
 */
function scan(onTimer: boolean): void {
  const root = sceneRoot();
  // a timer scan walks the scene again: a panel that the walk of a turn did not hold can be in it now
  const walk = root && (onTimer ? walkPanels(root) : walkOfTurn(root));
  if (walk && [...waiting.keys()].some((options) => walk.found.has(options))) {
    walk.panels.forEach(openPanel);
  }
  for (const [options, wait] of waiting) {
    wait.scans += onTimer ? 1 : 0;
    const otherRoot = !!root && root !== wait.root;
    if (walk?.found.has(options) || otherRoot || wait.scans >= RETRY_MS.length) {
      waiting.delete(options);
    }
  }
  if (waiting.size === 0) {
    clearTimeout(timer);
    timer = undefined;
  } else if (timer === undefined) {
    // the newest panel sets the delay
    const scans = Math.min(...Array.from(waiting.values(), (wait) => wait.scans));
    timer = setTimeout(onRetry, RETRY_MS[scans]);
  }
}

function onRetry(): void {
  timer = undefined;
  try {
    scan(true);
  } catch {
    waiting.clear();
  }
}

/** Gives the outer provider of the panel an open gate and renders the panel again, when all checks pass. */
function openPanel(panel: ScenePanel): void {
  try {
    if (isOff(panel.state.options)) {
      return;
    }
    const provider = panel.state.$data;
    if (!isOwnProvider(panel, provider) || patched.has(provider)) {
      return;
    }
    // the gate is open: the panel shows its data
    // the key of `beforeFirstResult`: without it the panel would show "No data" before the first result
    const key = panel.onOptionsChange;
    if (typeof key !== 'function' || provider.isDataReadyToDisplay() || !Object.isExtensible(provider)) {
      return;
    }
    // only hidden queries: the panel waits for no data, so its gate stays as Grafana has it
    const queries = queriesOf(provider);
    if (queries.length > 0 && queries.every(isHidden)) {
      return;
    }
    Object.defineProperty(provider, 'isDataReadyToDisplay', { value: openGate, configurable: true, writable: true });
    patched.add(provider);
    if (queries.length > 0) {
      awaiting.add(key);
    }
    panel.forceRender();
  } catch {
    // today's behaviour
  }
}

/** The queries of the query runner of the provider (the provider or its source); none when it has no list. */
function queriesOf(provider: DataProvider): unknown[] {
  const source = provider.state.$data;
  const runner = isNode(source) ? source : provider;
  const queries = runner.state.queries;
  return Array.isArray(queries) ? queries : [];
}

/** A hidden query gives the panel no data. */
const isHidden = (query: unknown): boolean => (query as { hide?: unknown } | null)?.hide === true;

/**
 * The panel data for the component of a panel. Before the first result of a panel that this module opened, scenes
 * pass their placeholder (state Done, no request, no series): this gives a copy with the state NotStarted, which the
 * panel shows as loading. Any other data ends the wait of the panel. Every other panel gets its data as it is: for a
 * panel with no queries, the same placeholder means "no data". `key` is the prop `onOptionsChange`.
 *
 * A known limit: when the user cancels the first query in its first 200 ms (before Grafana sends the Loading data with
 * the request), the cancel gives the placeholder again, and the panel shows loading until the next refresh.
 */
export function beforeFirstResult(key: unknown, data: PanelData): PanelData {
  if (typeof key !== 'function' || !awaiting.has(key)) {
    return data;
  }
  if (data.state !== LoadingState.Done || data.request || data.series.length > 0) {
    awaiting.delete(key);
    return data;
  }
  let copy = notStarted.get(data);
  if (!copy) {
    copy = { ...data, state: LoadingState.NotStarted };
    notStarted.set(data, copy);
  }
  return copy;
}

/**
 * True for a provider of a known kind that only this panel uses: a transformer (Grafana wraps the query runner of
 * each dashboard panel in one) or a query runner. A provider that another panel shares, for example in the panel
 * editor, has another shape.
 */
function isOwnProvider(panel: ScenePanel, provider: unknown): provider is DataProvider {
  if (
    !isNode(provider) ||
    provider.parent !== panel ||
    typeof (provider as DataProvider).isDataReadyToDisplay !== 'function' ||
    Object.prototype.hasOwnProperty.call(provider, 'isDataReadyToDisplay') ||
    typeof provider.subscribeToState !== 'function'
  ) {
    return false;
  }
  const source = provider.state.$data;
  const transformer = Array.isArray(provider.state.transformations) && isNode(source) && source.parent === provider;
  const runner =
    Array.isArray(provider.state.queries) && typeof (provider as { runQueries?: unknown }).runQueries === 'function';
  return transformer || runner;
}
