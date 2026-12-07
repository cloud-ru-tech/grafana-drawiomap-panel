# Coding standards

Read this file when you review a diff. Each rule needs judgement. Mechanical rules are in the linters, `tsc` and the git hooks.

## Grafana first

- Use the Grafana model before a custom option: field config, thresholds, colour schemes, overrides, units, data links, `replaceVariables`. Add a panel option only when Grafana has no equivalent. `docs/adr/0002-grafana-native-colours.md` gives the colour reasoning.
- Use `@grafana/ui` components and theme tokens (`useTheme2`), not hand-made widgets or fixed colours.
- Three Grafana version facts are separate. Keep them apart in code and docs:
  - The minimum supported Grafana is `grafanaDependency` in `src/plugin.json`: `>=12.3.0`.
  - The compile-time API is the pinned `@grafana/*` version in `package.json` (12.4.x). It is what `tsc` checks against, not a support claim.
  - The tested matrix is 12.3, 12.4 and 13.3 (`docker-compose.yaml`, `docs/acceptance.md`).
- A new Grafana API must exist in each version of the tested matrix, also when the compile-time pin has it.

## One concept, one function

- Each concept has one shared function. All callers use it. Examples: `yDomain` and `combinedTop` (`src/rows/domain.ts`) for chart ranges; `capacity` and `inFieldUnit` (`src/binding/capacity.ts`) for every capacity; `halfState` (`src/binding/engine.ts`) for the state of a link half and of a card direction; `panelQueries` (`src/query/panelQueries.ts`) for the state of the panel queries; `describeEntry` (`src/problems/catalogue.ts`) for the text of a report entry. A diff that computes the same thing a second time inline is a finding.
- Binding, template, reduction and range logic is pure and has unit tests next to it. Components only show the result.

## State and data

- A value that is missing shows as "no data" in grey. It must never show as a good state (green, 0 %).
- On refresh, keep the last good render until the new data arrives. A refresh must not reset zoom, a pinned card or the open editor.
- Silently migrate or ignore removed panel options when loading a saved dashboard. The panel supports only v4 binding configs (`options.config`). A config with any version other than `version: 4` fails schema validation. The diagram still loads and its cells stay unbound.
- Graphs start at zero by default. A change to the Y range goes through `yDomain`.

## View mode and the editor

- View mode loads no draw.io code. Only the editor modal loads `dist/drawio`.
- A file lives in the lowest directory of the layer order that fits (`docs/adr/0006-layer-order-and-view-chunk-boundary.md`): the config language in `src/config/`, the row model of cards and charts in `src/rows/`, the problems in `src/problems/`, the panel root in `src/panel/`. An import between directories goes down only. The view chunk holds no editor, option or setup-problem code. `npm run check:imports` checks both rules. The layer order has no exception list: move the import or the module, and do not add an exception.
- The editor runs in the opaque-origin iframe and talks only through the MessagePort with the token. A change that weakens this needs an ADR update. See `docs/adr/0001-bundled-editor-opaque-origin.md` and `docs/security.md`.
- The SVG sanitiser output is idempotent: sanitising twice gives the same string.

## Rendering and layout

- Link colour overlays stay below the link labels and inside the edge's own z-order.
- Cards and controls must work on a phone: tap to pin, the sheet fixed to the viewport, no hover-only actions.
- For a layout change, the author attaches or inspects a screenshot. A layout claim with no screenshot is a finding.

## Privacy

- Fixtures, screenshots, tests, docs and commit messages use only the synthetic demo network. A real hostname, address, ISP, private repo name or home path is a blocking finding, even when the hooks do not catch it.

## Docs

- A change to an option updates its page in `docs/guide/` in the same diff. A change to a field of the config (`src/config/v4.ts`), to the matcher, to a template or to a report entry updates `docs/guide/bindings.md` in the same diff.
- A change to the short line of a problem or of a report entry (`src/problems/`) updates `docs/guide/problems.md` in the same diff. `src/problems/catalogue.test.ts` fails when the page does not have the line.
- A change to a check, a command or a tested Grafana version updates Part 1 of `docs/acceptance.md`. A check that did not run on the commit is `Pending`, never a pass.
- A change to a decision in the spec adds a row to the "Superseded decisions" table or an ADR.
