# Glossary

Shared domain language for the DrawioMap Grafana panel. Every term names a concept in the diagram, its bindings, its views, or its diagnostics.

## Diagram and bindings

**Diagram**:
The authored draw.io drawing stored in a panel, made of editable source XML and its exported SVG.

**Cell**:
One identifiable element on the current diagram page, such as a node, port, link, or region.
_Avoid_: element (when referring to a diagram object).

**Cell attribute**:
Metadata stored on a cell in the diagram (such as `bind`, `key`, `port`, or `cap`), read as own, inherited from an owner cell, or supplied by a link end.

**Series label**:
A key-value label attached to a time series returned by a Grafana query.
_Avoid_: cell attribute, tag.

**Series**:
One numeric field of a data frame of a query, with its series labels, its field name and its field config. Fields with equal labels and an equal field name are one series.
_Avoid_: frame (a frame can hold many series), metric.

**Wide frame**:
A data frame with one time field and more than one numeric field. Each numeric field is a series.
_Avoid_: multi-field frame, table.

**Binding config**:
The panel's declarative binding specification linking cells to Grafana queries through binding classes and cell overrides.

**Binding class**:
A named set of bindings that cells join through their `bind` attribute, optionally extending a parent class.
_Avoid_: pattern, rule, class token.

**Cell override**:
A per-cell entry in the binding config that overrides fields inherited from its binding class.
_Avoid_: bare "override" when field overrides are also in scope.

**Field override**:
A Grafana field-configuration override that sets units, thresholds, value mappings, or colour schemes for matched queries or series.
_Avoid_: bare "override" when cell overrides are also in scope.

**Binding use**:
One query reference inside a binding class or cell override for a specific role: status, text, link feed, capacity, card row, or chart region.
_Avoid_: setting (when naming a specific query binding).

**Match block**:
The label matchers on a binding use that select which query series belong to a cell.
_Avoid_: selector, pattern.

**Bound cell**:
What one bind found for one cell: its effective binding class, its bound uses and the patch that paints it. A configured cell that cannot bind has only the patch that paints it as unavailable. The type is `BoundCell` in `src/binding/bind.ts`.
_Avoid_: resolved cell, cell entry.

**Bound use**:
One binding use of one bound cell with what the bind found for it: the query state of its refId, the series that its match block selects, or the reason why the use is not usable. The card, the chart regions and the inspector read it and derive nothing again. The type is `BoundUse` in `src/binding/bind.ts`.
_Avoid_: resolved use. Do not say "binding use" for the result of a bind: a binding use is the config entry.

## Links, data and status

**Drawn end**:
The source or target endpoint of an edge as drawn in the diagram geometry.

**Measured end**:
The endpoint of a link whose device provides the traffic counters and implicit identity for that link.

**Link half**:
One of the two drawn halves of a link stroke, representing one geometric direction between its drawn ends.
_Avoid_: leg, direction (when naming the drawn segment).

**Feed**:
Which traffic counter direction (`up` or `down`) a link half displays, determined by the link's measured end.

**Directional capacity**:
The maximum rate denominator resolved for one link half to compute utilisation.
_Avoid_: field Max, link width, utilisation.

**Query state**:
The state of the panel queries for one panel data object: for each refId, `loading`, `ready`, `empty` or `error`, with its frames, its series and its errors. The panel reads it one time for each data object (`PanelQueries` in `src/query/panelQueries.ts`), and the bind, the cards, the problems and the bindings editor all use that one reading. A query that completed an earlier load keeps its empty result during a refresh.
_Avoid_: query snapshot (the state of one refId only), panel snapshot, saved dashboard.

**Status state**:
The health state of a cell derived from its status query: `normal`, `warning`, `critical`, `down`, `missing`, or `stale`.
_Avoid_: status severity.

**Freshness limit**:
The maximum allowed age of a query sample before a cell or row is considered **stale** (old data), distinct from missing data or a failed query.

## Views and overlays

**Stage**:
The mounted, interactive SVG canvas of a diagram inside a panel view or editor preview.

**Card**:
The detail view for a cell (transient on hover, or pinned on click or tap; rendered as a bottom sheet on narrow viewports), showing status, link directions, configured **card rows**, and links.
_Avoid_: popup, tooltip (when naming the cell card).

**Chart region**:
A time-series chart rendered directly over a cell's painted box on the stage.
_Avoid_: card sparkline, card chart.

**Link value label**:
A generated rate or utilisation label drawn beside a link half on the stage, distinct from an authored text label in the diagram.

**Colour legend**:
The panel's generated scale and state legend, distinct from any **symbol legend** drawn inside the diagram itself.

**Highlight entry**:
One item of the **Highlight by** option: a cell attribute name (`role`) or a scoped path (`site/room/rack`) whose earlier names are parent attributes of the same cell. The option saves its canonical text: the names trimmed and in lower case.
_Avoid_: filter, inventory key.

**Highlight value**:
One choice of the **Highlight by** control: a value of a highlight entry in the diagram, with its parent values, and the cells that carry it in their own attributes. The type is `HighlightValue` in `src/legend/highlightBy.ts`.

**Highlight selection**:
The highlight value that a viewer selected in one panel: its entry and its key, not its cells. It is the last source of the highlight (`litCells`): a temporary highlight of the problem list or a legend comes first. It lives in the memory of the panel, not in the options or the URL.
_Avoid_: filter, pick.

**Bindings editor**:
The modal split editor opened from panel edit to author the binding config, inspect cell matches, and edit cell attributes.
_Avoid_: bindings popup, split editor.

## Reports and problems

**Report entry**:
One typed finding produced while validating or binding a diagram, config, and query data. Some entries appear only in the match report; others surface as setup problems. One catalogue (`src/problems/catalogue.ts`) holds the short line, the cause and the fix of each entry kind for every reader. The entry types are in `src/config/report.ts`.
_Avoid_: notice.

**Match report**:
The per-class list of report entries and series match counts shown inside the bindings editor.

**Problem**:
One thing that the panel cannot show as normal. A problem is either a data problem or a setup problem.
_Avoid_: warning (a warning is one severity), issue, status band row.

**Severity**:
The urgency level of a problem (`error`, `warning`, or `stale`), used to rank problems and colour the problem icon.
_Avoid_: status state.

**Data problem**:
A problem that comes from live data at view time. Cell problems are grouped by severity, kind (the cause) and query, for example "3 cells show old data: query A". Failed queries that a cell uses are grouped by datasource and cause. Shown to every viewer, in view mode and in panel edit, only while the option **Show problems** (`problems.show`) is on.

**Setup problem**:
A problem for the dashboard author: an error in the binding config or in a cell attribute, or a failed query that no cell uses. Shown only in panel edit, also when **Show problems** is off. "For the author" is a rule about who sees it: the cause of an unused failed query can be outside the dashboard.

**Problem icon**:
The floating triangle in the top-left corner of the panel. Its number is the count of the problems in the list, its colour is the worst severity. It opens the problem list. It never moves the diagram.
_Avoid_: warning badge, status band.

**Problem list**:
The list that the problem icon opens. Each problem has a short line (what and where) and details (the cause and the fix).
