# 5. Saved binding config persistence and draft conflict model

- Status: accepted
- Date: 2026-12-07

## Context and problem statement

The panel stores its binding config (`options.config`) as plain JSON inside Grafana panel options, while authors edit it as YAML in the bindings editor alongside cell attributes written into the diagram XML/SVG. Two host behaviours make naive writes unsafe:

1. In Grafana 12 and 13, `VizPanel.onOptionsChange` (`@grafana/scenes`) deep-merges an options update into the existing options object key by key. Passing a new map with a removed class, override, or field silently leaves the old key in place.
2. While the bindings editor is open, the saved diagram or binding config can change underneath the draft (for example from another edit path or concurrent update), and YAML formatting can reorder map keys without changing the config's meaning.

## Decision

Store the binding config as v4 JSON (`version: 4`) and adapt writes and conflict checks at the persistence boundary:

- **Explicit key deletion (`configUpdate`):** before calling `onOptionsChange`, recursively compare `stored` and `next` maps and emit `[removedKey, undefined]` entries for every key absent from `next` (using `Object.fromEntries` so keys such as `__proto__` stay own properties). Grafana's merge replaces removed keys with `undefined`, and dashboard JSON drops them. Lists replace as a whole and emit no `undefined`.
- **Canonical draft revision (`baseRevision` / `hasConflict`):** when the bindings editor opens and after each Apply, pin `{ hash: diagram?.hash, config: sortedJson(options.config) }` where `sortedJson` sorts map keys recursively. On Apply, reject silent overwrites if either the diagram hash or canonical config differs from the pinned base, and apply config and diagram edits together.

## Consequences

- Good: deleting classes, overrides, or nested fields works reliably across Grafana 12.3, 12.4, and 13 without leaving ghost keys.
- Good: key reordering in YAML does not trigger false dirty state or false conflict errors.
- Good: topology generators and dashboards exchange plain JSON (`version: 4`), while authors edit YAML.
- Bad: conflict detection is client-side against the loaded panel options, not a server compare-and-swap.
- Bad: Grafana upgrades must keep the `onOptionsChange` merge semantics checked by the matrix E2E tests (`tests/split-editor.spec.ts`).

## More information

`src/config/storedConfig.ts`, `src/editor/revision.ts`, `src/editor/popup/draftSession.ts` (the state machine of the draft: Apply, the conflict check, Reload and Keep my draft), `src/editor/popup/useBindingsDraft.ts`, `src/editor/popup/SplitEditor.tsx`, `tests/split-editor.spec.ts`.
