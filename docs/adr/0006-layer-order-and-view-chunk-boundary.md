# 6. Source layer order and view/editor chunk boundary

- Status: accepted
- Date: 2026-12-07

## Context and problem statement

View mode runs on every dashboard load for every viewer and must stay fast, small, and free of authoring code (draw.io, the YAML parser, Monaco glue, and edit-only setup-problem prose). Earlier cleanups banned file-level import cycles (`src/importCycles.test.ts`) and listed 22 editor-only files in `src/viewChunk.test.ts`, but two gaps remained:

1. All 14 directories in `src/` formed a single strongly connected component with six two-way directory pairs, spreading config, query, row, and problem concerns across layers.
2. `src/viewChunk.test.ts` checked only an enumerated file list, so newly added editor or option modules were not guarded automatically, and edit-only setup-problem formatting grew the view chunk to 97% of its 400 KB raw budget (`dist/module.js`).

## Decision

Enforce three structural boundaries in tests and the build:

1. **Downward-only directory DAG:** `src/` directories import only downwards along a declared layer order (`util` → `adapter` / `config` / `query` → `binding` → `rows` / `problems` / `legend` / `render` → `visuals` / `interact` / `stage` → `components` → `options` / `editor`), checked by an automated import-graph test alongside `src/importCycles.test.ts`.
2. **Fail-closed view/editor chunk split:** view mode (`src/module.ts` static value graph) must never import `src/editor/`, `src/options/`, the `yaml` parser, draw.io assets, or edit-only setup-problem formatters, except through a small, explicit allowlist of view-safe shims (`popupBus`, `lazyChunk`, `dialogSize`). New files under editor-only subtrees are rejected from the view chunk automatically. Bundle checks track gzip size alongside the raw budget.
3. **DOM-owned stage painters:** SVG patch application, link overlays, link value labels, and hover focus stay imperative DOM code behind one per-stage painter seam rather than React components, keeping pan/zoom/refresh mutation budgets predictable.

## Consequences

- Good: viewers download only view-mode code and data-problem formatting; adding a new editor file or upward directory import fails fast in lint/unit tests.
- Good: config parsing, query normalization, row building, and problem formatting each live in one discoverable layer.
- Bad: `src/config/` must keep runtime schema/validation (used in view mode) strictly separated from YAML text parsing/writing (async editor chunks only).
- Bad: moving files to resolve the existing six directory pairs requires coordinated, mechanical import-path commits.

## More information

`src/importCycles.test.ts`, `src/viewChunk.test.ts`, `scripts/check-bundle.sh`, `webpack.config.ts`, `docs/adr/0001-bundled-editor-opaque-origin.md`.
