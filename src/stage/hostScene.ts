/*
 * The scene objects of the host dashboard: `window.__grafanaSceneContext`, which a dashboard scene sets when it
 * activates (Grafana 11 and later). They are not a public API. Every read checks the shape of what it finds; a shape
 * that differs gives "not found", and the caller does nothing.
 */

export interface SceneNode {
  state: Record<string, unknown>;
  parent?: SceneNode;
  setState?: (state: Record<string, unknown>) => void;
  forEachChild?: (visit: (child: SceneNode) => void) => void;
  subscribeToState?: (handler: () => void) => { unsubscribe: () => void };
}

export const isNode = (o: unknown): o is SceneNode =>
  !!o && typeof o === 'object' && !!(o as SceneNode).state && typeof (o as SceneNode).state === 'object';

/** The root of the active dashboard scene, or undefined. Does not throw. */
export function sceneRoot(): SceneNode | undefined {
  try {
    const root =
      typeof window === 'undefined' ? undefined : (window as { __grafanaSceneContext?: unknown }).__grafanaSceneContext;
    return isNode(root) && typeof root.setState === 'function' ? root : undefined;
  } catch {
    return undefined;
  }
}

/** A dashboard has some hundred scene objects; the limits only stop a cycle or a graph that is not a dashboard. */
const MAX_DEPTH = 32;
const MAX_NODES = 5000;

/**
 * Visits the scene objects under `root` (the root too), depth first, each object one time. `visit` returns `skip`
 * to not go into the children of the object, or `stop` to end the walk. A node whose `visit` or `forEachChild`
 * throws is skipped with its children. The walk does not throw.
 */
export function walkScene(root: SceneNode, visit: (node: SceneNode) => 'skip' | 'stop' | void): void {
  const seen = new WeakSet<object>();
  const stack: Array<[SceneNode, number]> = [[root, 0]];
  for (let count = 0; stack.length > 0 && count < MAX_NODES; count++) {
    const [node, depth] = stack.pop()!;
    if (seen.has(node)) {
      continue;
    }
    seen.add(node);
    try {
      const next = visit(node);
      if (next === 'stop') {
        return;
      }
      if (next === 'skip' || depth >= MAX_DEPTH || typeof node.forEachChild !== 'function') {
        continue;
      }
      const children: SceneNode[] = [];
      node.forEachChild((child) => {
        if (isNode(child)) {
          children.push(child);
        }
      });
      // reversed on the stack: the walk visits the children in their order
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push([children[i], depth + 1]);
      }
    } catch {
      // a node with an unexpected shape: skip it and its children
    }
  }
}
