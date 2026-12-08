# 4. Draw before data

- Status: accepted
- Date: 2026-12-02

## Context and problem statement

In Grafana 12.3, 12.4, 13.2 and 13.3, Grafana scenes mounts a panel plugin component only after the panel data provider says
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
5. A guarded per-instance `isDataReadyToDisplay` override on each panel's outer data provider, triggered from both
   `setMigrationHandler` callbacks (`onPanelMigration` and `shouldMigrate`), paired with a panel-side loading rule for
   `emptyPanelData` and a **Draw before data** panel option.

## Decision outcome

Option 5.

- **Panel option:** add `drawBeforeData` (boolean, category `['View']`, default `true`, `undefined` means on).
- **Trigger:** hook into both callbacks of `setMigrationHandler` (`onPanelMigration` and `shouldMigrate`) in
  `src/module.ts`. Scenes calls `shouldMigrate` from `VizPanel._pluginLoaded` only when the saved `pluginVersion` equals
  the current version, and calls `onPanelMigration` otherwise, in both cases before the first query result opens the
  gate. Their return values stay unchanged.
- **Scene lookup:** read `window.__grafanaSceneContext` (the same internal global that `src/stage/gridHeight.ts` uses)
  and walk the scene graph with each host object's own `forEachChild` method (no plugin-local scenes classes or
  `instanceof`), bounded by a visited `WeakSet`, depth 32 and 5000 nodes. Match `VizPanel` instances by
  `state.pluginId === 'cloudru-drawiomap-panel'` and a `forceRender` method. The temporary migration model shares the
  `VizPanel`'s `state.options` object, so reference equality identifies the waiting panel. The read of the global and
  the walk are in `src/stage/hostScene.ts` (`sceneRoot`, `walkScene`), shared with the **Fit height** button.
- **One walk for each turn:** a dashboard with many panels of this plugin calls the trigger once for each panel, often
  in one turn of the event loop. The calls of one turn share one walk of the scene for each root, and all waiting
  panels share one retry timer. So N panels cost one walk in a turn, not N.
- **Timing:** scan immediately when the callback runs. If the panel is not yet found (the global is unset, or still
  points to the previous dashboard because child panels activate before the parent scene), scan again on bounded timers
  at 0, 16, 48, 96, 160, 240 and 400 ms. Stop when the panel is found, when a new root does not hold it, or after the
  7th timer scan. No timer stays active.
- **Instance patch:** when the matching panel has `options.drawBeforeData !== false`, install an own-property
  `isDataReadyToDisplay = () => true` via `Object.defineProperty` on that panel's own outer data provider
  (`state.$data`), and then call `panel.forceRender()`. No restore is needed because the runner gate stays open after
  the first result. Never patch a prototype, never patch a shared upstream provider, never set `_hasFetchedData`, and
  never run or change queries.
- **Fail-safe rules:** use structural shape checks only, with no Grafana version list. Patch only a provider whose
  `parent` is this panel and that looks like a transformer (`transformations` array plus its own `$data` child) or a
  runner (`queries` array plus `runQueries`). Skip a provider that already has an own `isDataReadyToDisplay`, a
  non-extensible provider, a gate that is already open, and unknown shapes such as `DataProviderSharer` or
  `DataProviderProxy`. Skip also a panel whose queries are all hidden (`hide: true` on each query of the runner): such
  a panel waits for no data, so its gate stays as Grafana has it. Wrap every global access, traversal (per node), property write and render trigger in
  `try/catch`. On any unexpected shape, do nothing so Grafana falls back to its normal loading behaviour. In the
  frontend sandbox, try anyway: if the membrane blocks or shadows the write, nothing breaks.
- **Panel-side loading rule:** when the gate opens before the runner emits data, `VizPanel.applyFieldConfig(undefined)`
  passes `emptyPanelData` (`state: Done`, `series: []`, `request: undefined`). A panel with no queries gets the same
  data for ever (`createPanelDataProvider` returns no provider for empty targets), and `SceneQueryRunner.cancelQuery`
  emits it when the user cancels before the first packet. So the shape alone does not mean "pending", and
  `panelQueries` (`src/query/panelQueries.ts`, the one read model of the panel data; it replaced `panelSnapshot`)
  reads it as `empty` (no data), as before. The evidence is panel-local: when `drawBeforeData.ts` opens
  the gate of a panel whose runner has a query, it records the panel's `onOptionsChange` function in a `WeakSet`.
  Scenes set that function once for each `VizPanel` (a class field) and pass it to the component as a prop. The
  options object cannot be the key: `_pluginLoaded` replaces it with the options with defaults. At the panel boundary
  (`DrawioMapPanel`), `beforeFirstResult` replaces only that placeholder of a recorded panel with a copy whose state is
  `NotStarted` (one copy for each data object, so the cache of `panelQueries`, keyed by the data object, holds no stale
  reading). The first data that is not the placeholder clears the record: Grafana sends `Loading` with the `request`
  after 200 ms, then the result. Bound cells render in the grey loading state, hover cards show "Loading data", and
  `missing: down` stays `missing` (grey), never `down` (red). A loading query is never a problem, so the problem icon
  does not show while "Loading data" is its only state. Known limit: a cancel in the first 200 ms gives the
  placeholder again, and the panel keeps the loading look until the next refresh. The owner accepted this limit
  (2026-12-02): a data-layer update (the built-in annotations) gives the same Done placeholder without a request, so a
  rule that clears the loading look on it would show "No data" too early on almost every dashboard.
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
  `isDataReadyToDisplay`, `forceRender`, and migration callback timing).
- Bad: best-effort only. A future Grafana release can change those internals and silently revert to normal loading until
  the patch is updated.
- Upstream path: [grafana/scenes#1724](https://github.com/grafana/scenes/issues/1724) asks for an official `PanelPlugin`
  opt-in (`setRenderBeforeData`). When that ships in every supported Grafana version, this internal patch can retire.

## Grafana upgrade checklist

Check these files in `@grafana/scenes` and Grafana on each supported Grafana upgrade:

Last check: 2026-12-02, Grafana 12.4.16 (scenes 7.4.1) and 13.3.2 (scenes 9.1.1), against scenes 7.3.0 and 8.13.5. No
change in the items below. Scenes 9.1.1 also opens the runner gate when the primary queries are done and extra query
providers still load; this does not change the patch. grafana/grafana#136757 (`skipDefaultQuery`, ready runners with no
query) is not in 13.3.2; it does not change a panel that does not opt in.

1. `components/VizPanel/VizPanel.tsx` (`@grafana/scenes`): confirm `_pluginLoaded` still calls `shouldMigrate` or
   `onPanelMigration` before the gate opens, the temporary model still shares `state.options`, `onOptionsChange` is
   still a class field that `VizPanelRenderer` passes to the component, `forceRender` still
   triggers a render, and `applyFieldConfig(undefined)` still returns `emptyPanelData` (`state: Done`, `series: []`,
   `request: undefined`).
2. `components/VizPanel/VizPanelRenderer.tsx` (`@grafana/scenes`): confirm `isReadyToRender` still checks
   `isDataReadyToDisplay()` on `sceneGraph.getData(model)` and no new gate hides `<PanelComponent />`.
3. `querying/SceneDataTransformer.ts` and `querying/SceneQueryRunner.ts` (`@grafana/scenes`): confirm
   `SceneDataTransformer` stays the outer `state.$data` provider and delegates `isDataReadyToDisplay()` to its source,
   and confirm `SceneQueryRunner` readiness still depends on `_hasFetchedData` without breaking `setContainerWidth()` or
   `onDataReceived()`.
4. `core/SceneObjectBase.tsx` (`@grafana/scenes`): confirm `forEachChild` and `parent` still expose the scene tree and
   provider ownership.
5. `dashboard-scene/scene/DashboardScene.tsx` (Grafana): confirm `window.__grafanaSceneContext` is still set on
   activation and restored on deactivation.
6. `dashboard-scene/utils/createPanelDataProvider.ts` (Grafana): confirm it still wraps the runner in a
   `SceneDataTransformer`.
7. `dashboard-scene/saving/DashboardSceneChangeTracker.ts` (Grafana): confirm a `_renderCounter`-only update from
   `forceRender()` is still excluded from dirty tracking.
8. `querying/SceneQueryRunner.ts` (`@grafana/scenes`): confirm `state.queries` is still the list of the panel queries
   and a hidden query still has `hide: true`. The hidden-query check reads both.
9. The **Fit height** button (`src/stage/gridHeight.ts`) is a second user of the private scene objects, and the only
   one that writes to them (`docs/guide/zoom.md`, "Fit the panel height"). Confirm these items in the dashboard
   scene of Grafana:
   - The root still has `state.isEditing`.
   - The grid item of a panel is still the parent of the scene panel with the key `panel-<id>`. It still has
     `state.body`, an integer `state.height` and an integer `state.y`. A repeated panel still has `variableName` or
     `repeatedPanels` on its item.
   - `setState({ height })` on the grid item still makes the panel lower and makes the dashboard dirty.
   - A layout parent still takes `setState({ children: [...] })` and places its panels again.

   On another shape the button must not show, and the panel must write nothing. Run `tests/fit-height.spec.ts` on
   each version of the matrix.

## More information

`docs/guide/zoom.md`, "Draw before data". `src/stage/drawBeforeData.ts` (`beforeFirstResult`), `src/stage/hostScene.ts`,
`src/query/panelQueries.ts`, `src/panel/DrawioMapPanel.tsx`, `src/module.ts`, `tests/draw-before-data.spec.ts`. The
**Fit height** write: `src/stage/gridHeight.ts`, `tests/fit-height.spec.ts`. Upstream feature request: https://github.com/grafana/scenes/issues/1724.
