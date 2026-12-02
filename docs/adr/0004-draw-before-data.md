# 4. Draw before data

- Status: accepted
- Date: 2026-12-02

## Context and problem statement

In Grafana 12.3, 12.4 and 13.2, Grafana scenes mounts a panel plugin component only after the panel data provider says
that data is ready to display. `VizPanelRenderer` checks `dataObject.isDataReadyToDisplay()` before it renders
`<PanelComponent />`. The outer `SceneDataTransformer` delegates that check to `SceneQueryRunner`, which returns
`Boolean(this.state._hasFetchedData)`. `_hasFetchedData` stays `false` until `onDataReceived()` gets a `PanelData`
packet whose state is not `Loading`.

While that gate is closed, Grafana draws only `<PanelChrome>`, an empty panel body, and the top loading bar after
200 ms. On a dashboard with slow queries, the user sees a blank box instead of the network diagram until the first
query finishes. Grafana gives panel plugins no public API, no builder method, and no `plugin.json` flag (other than
`skipDataQuery`) to mount before the first query result.

## Decision drivers

- Show the diagram before the first query result arrives, with bound cells in today's grey loading look and hover cards
  showing "Loading data".
- Keep all native Grafana panel features: the Query, Transform and Alert tabs, `-- Mixed --` datasources, field config
  overrides and thresholds, Inspect, Explore, Alerting from panel, query caching, and saved panel targets.
- Fail safe on Grafana upgrades and in the frontend sandbox: any unexpected host shape must leave Grafana's normal
  loading behaviour unchanged.
- Do not break width-dependent initial queries (`maxDataPointsFromWidth`) and do not mark the dashboard dirty.
- Never show `missing: down` cells as red before a real query result arrives.
- Let dashboard authors turn the behaviour off per panel.

## Considered options

1. `skipDataQuery: true` in `plugin.json`, with the plugin running its own queries via `getDataSourceSrv()` or
   `getRunRequest()`.
2. Mutating `SceneQueryRunner` state (`setState({ _hasFetchedData: true })`) through `window.__grafanaSceneContext`.
3. A query-side trick (a fast extra query or a companion streaming datasource plugin).
4. DOM injection of the SVG from `src/module.ts` outside the React panel component.
5. A guarded per-instance `isDataReadyToDisplay` override on each panel's outer data provider, triggered from
   `setMigrationHandler`'s `shouldMigrate` callback, paired with a panel-side loading rule for `emptyPanelData` and a
   **Draw before data** panel option.

## Decision outcome

Option 5.

- **Panel option:** add `drawBeforeData` (boolean, category `['View']`, default `true`, `undefined` means on).
- **Trigger:** hook into `shouldMigrate` in `src/module.ts`. Scenes calls `shouldMigrate` from `VizPanel._pluginLoaded`
  for each panel when the plugin loads, before the first query result opens the gate. Its boolean return value stays
  unchanged.
- **Scene lookup:** read `window.__grafanaSceneContext` (the same internal global that `src/stage/gridHeight.ts` uses)
  and walk the scene graph with host methods (`forEachChild`), never with plugin-local scenes classes or `instanceof`.
  Match panels by `state.pluginId === 'simnv-drawiomap-panel'`.
- **Instance patch:** when a matching panel does not have `drawBeforeData === false`, install an own-property
  `isDataReadyToDisplay = () => true` on that panel's own outer data provider (`state.$data`, normally a
  `SceneDataTransformer`), tracked idempotently with a `WeakSet` or `WeakMap`, and then call `panel.forceRender()`.
  Never patch a prototype, never patch a shared upstream provider, never set `_hasFetchedData`, and never run or change
  queries.
- **Fail-safe rules:** use structural shape checks only, with no Grafana version list. Wrap every global access,
  traversal, property write and render trigger in `try/catch`. On any unexpected shape, do nothing so Grafana falls back
  to its normal loading behaviour. In the frontend sandbox, try anyway: if the membrane blocks or shadows the write,
  nothing breaks.
- **Panel-side loading rule:** when the gate opens before the runner emits data, `VizPanel.applyFieldConfig(undefined)`
  passes `emptyPanelData` (`state: Done`, `series: []`, `request: undefined`). `panelSnapshot`
  (`src/query/panelSnapshot.ts`) reads `state === Done && !request && !series.length` as `{ state: 'loading' }`. Bound
  cells render in the grey loading state, hover cards show "Loading data", and `missing: down` stays `missing` (grey),
  never `down` (red). A real `Done` response always carries `request`, so an empty completed query is unaffected.
- **Best-effort scope:** plain panels in dashboard view are the required coverage. Panel edit, View panel, repeats,
  library panels and public dashboards are best-effort and must not break. A fast query can still mount the panel before
  the patch runs. No "hold until all queries finish" logic is added.

### Why the other options were rejected

- **Option 1 (`skipDataQuery: true` + own queries):** `skipDataQuery` is plugin-wide, not per panel. Grafana deletes
  `panel.state.$data`, strips saved `targets`, hides the Query/Transform/Alert tabs, removes data tabs from Inspect,
  breaks Explore and "New alert rule from panel", breaks public dashboard server queries, and skips `applyFieldConfig`
  field overrides and thresholds.
- **Option 2 (setting `_hasFetchedData: true`):** `SceneQueryRunner.setContainerWidth()` checks
  `!this.state._hasFetchedData` before running width-dependent initial queries (`maxDataPointsFromWidth: true`).
  Setting `_hasFetchedData` early can prevent initial queries from running at all. Calling `setState` on the runner
  without `data` also marks the dashboard dirty in `DashboardSceneChangeTracker`.
- **Option 3 (query-side trick):** `-- Mixed --` uses `forkJoin` and waits for every sub-datasource to finish before
  emitting, so a fast extra query does not open the gate. A companion streaming datasource requires installing and
  maintaining a second plugin and changes how users author queries.
- **Option 4 (DOM injection):** drawing an SVG into panel DOM nodes from `src/module.ts` bypasses React, duplicates
  sanitising and layout logic, and conflicts with Grafana theme, resize and panel chrome lifecycles.

### Consequences

- Good: dashboards with slow initial queries show the diagram in grey loading state immediately, then paint data
  colours when query results arrive.
- Good: all native Grafana query, transform, field config, inspect and alerting features work without change.
- Good: failures degrade silently to Grafana's normal loading bar, and users can turn the option off per panel.
- Bad: depends on undocumented Grafana and `@grafana/scenes` internals (`window.__grafanaSceneContext`, `state.$data`,
  `isDataReadyToDisplay`, `forceRender`, and `shouldMigrate` call timing).
- Bad: best-effort only. A future Grafana release can change those internals and silently revert to normal loading until
  the patch is updated.

## Grafana upgrade checklist

Check these files in Grafana and `@grafana/scenes` on each supported Grafana upgrade:

1. `VizPanelRenderer.tsx` (`@grafana/scenes`): confirm `isReadyToRender` still checks
   `dataObject.isDataReadyToDisplay()` and no new gate hides `<PanelComponent />`.
2. `SceneQueryRunner.isDataReadyToDisplay` (`SceneQueryRunner.ts` in `@grafana/scenes`): confirm readiness still depends
   on `_hasFetchedData` and that `setContainerWidth()` and `onDataReceived()` still behave as expected when the outer
   provider overrides `isDataReadyToDisplay`.
3. `SceneDataTransformer` (`SceneDataTransformer.ts` in `@grafana/scenes`): confirm it remains the panel's outer
   `state.$data` provider and delegates `isDataReadyToDisplay()` to its source.
4. `DashboardScene` global (`DashboardScene.tsx` in Grafana): confirm `window.__grafanaSceneContext` is still set on
   dashboard activation and exposes `forEachChild` across the panel tree.
5. `VizPanel._pluginLoaded` (`VizPanel.tsx` in `@grafana/scenes`): confirm `plugin.shouldMigrate` still runs for each
   panel at plugin load before the gate opens, and confirm `applyFieldConfig(undefined)` still returns `emptyPanelData`
   with `state: Done`, `series: []` and `request: undefined`.

## More information

`docs/guide/zoom.md`, "Draw before data". `src/query/panelSnapshot.ts`, `src/stage/drawBeforeData.ts`, `src/module.ts`,
`tests/draw-before-data.spec.ts`.
