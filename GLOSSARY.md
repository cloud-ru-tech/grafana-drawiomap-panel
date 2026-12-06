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

**Bindings editor**:
The modal split editor opened from panel edit to author the binding config, inspect cell matches, and edit cell attributes.
_Avoid_: bindings popup, split editor.

## Reports and problems

**Report entry**:
One typed finding produced while validating or binding a diagram, config, and query data. Some entries appear only in the match report; others surface as setup problems.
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
A problem that comes from live data at view time: a failed query used by the diagram, or a group of cells with the same severity, cause, and query (for example "3 cells show old data (query A)"). Shown to viewers unless `Show problems` is turned off.

**Setup problem**:
A problem that only the dashboard author can fix: a config or diagram attribute error, or a failed query unused by any binding. Shown only in panel edit.

**Problem icon**:
The floating triangle in the top-left corner of the panel. Its number is the count of the problems in the list, its colour is the worst severity. It opens the problem list. It never moves the diagram.
_Avoid_: warning badge, status band.

**Problem list**:
The list that the problem icon opens. Each problem has a short line (what and where) and details (the cause and the fix).
