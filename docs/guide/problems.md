# Problems

When the panel finds one or more problems, a **problem icon** shows in the top-left corner of the panel: a warning triangle with the number of problems. The icon floats above the diagram, so the diagram never moves when problems appear or clear. If you drag the legend onto the icon, the icon stays on top.

The colour of the icon shows the worst severity in the list:

- **Red** (`error`): one or more errors (down or critical cells, failed queries, or broken setup).
- **Orange** (`warning`): warnings only (warning-level cells, missing data, or non-blocking setup problems).
- **Stale colour**: old data only (uses the **Stale colour** option of the panel).

A query that has no result yet (**Loading data**) is never a problem. Loading alone does not show the icon. In panel edit, a setup problem can still show during the first load, because it does not wait for a query result (for example a class that is not valid).

## Reading the problem list

- Move the pointer onto the problem icon, or focus it with Tab, to see one short line for each problem.
- Click or tap the icon, or press Enter, to pin the **problem list**.
- In the list, each problem has a short line and a disclosure button (`▸`). Select a line to read its cause and fix.
- Move the pointer onto a problem row that affects cells, or focus its button with Tab, to light those cells on the diagram. The other cells dim, and the list fades so you can see the cells behind it. A problem about the whole panel lights nothing.
- Select **Close** (`×`), press Esc, or click outside the list to close it.

The list shows panel problems first, then cell problems, with the worst severity first and the largest cell count first.

## Data problems and setup problems

The panel splits problems into two groups:

- **Data problems** show to every viewer, in view mode and in panel edit. The option **Show problems** controls them (see below). They report live states from the queries: down or critical cells, warning-level cells, old data, missing data, empty values, and failed queries that a cell uses.
- **Setup problems** show only in **panel edit**. They report errors in the bindings, classes, queries, or cell attributes that a dashboard author can fix. A failed query that no cell uses is a setup problem too. In view mode, cells that cannot bind because of a setup problem show **No data** on their hover card and add nothing to the problem icon.

## Option: Show problems

In the **View** group of the panel options, **Show problems** (`problems.show`) is on by default.

- Turn **Show problems** off to hide **data problems** (the problem icon hides in view mode). The cell colours and the legend stay.
- In panel edit, **setup problems** still show when **Show problems** is off, so the author can still see broken bindings.
- Saved panels that used the earlier **Status summary rows** (`summary.maxRows`) option keep their setting: `0` reads as off, and any other number reads as on.
- `problems.show` wins. When a saved panel has `problems.show` and also `summary.maxRows`, the panel uses `problems.show` and ignores `summary.maxRows`.

## Problem reference

In the tables below:

- `{q}` is `query {refId} ({datasource})` when Grafana gives a display name for the datasource, or `query {refId}` when it does not.
- Failed queries are grouped by datasource and cause. Details list up to 8 failed queries with their expressions, then the error text once.
- Cell problems are grouped by severity, kind, and query. Details show up to 3 example values when relevant.

### Data problems: cell status

| Short line                                | Severity | Meaning                                                                                      | Fix                                                                                                                        |
| ----------------------------------------- | -------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `{n} cells are down: {q}`                 | error    | The formatted status value of these cells is `"Down"`.                                       | Examine the devices or links that the diagram shows as down.                                                               |
| `{n} cells are critical: {q}`             | error    | The values are in the red range of the panel thresholds.                                     | Examine the devices or links that the diagram shows in red.                                                                |
| `{n} cells are at the warning level: {q}` | warning  | The values are in the orange or yellow range of the panel thresholds.                        | Examine the devices or links that the diagram shows in orange or yellow.                                                   |
| `{n} cells show old data: {q}`            | stale    | The last value is older than the freshness limit (details show the age and limit).           | Make sure that the datasource still receives new data for these cells.                                                     |
| `{n} cells are down (no data): {q}`       | error    | The query returned no data for these cells, and the class sets `missing: down`.              | Examine the devices that the diagram shows as down. In panel edit, compare the labels in `match` with the cell attributes. |
| `{n} cells have no data: {q}`             | warning  | The query returned no data for these cells in the time range.                                | Select a longer time range. In panel edit, compare the labels in `match` with the cell attributes.                         |
| `{n} cells have no value: {q}`            | warning  | The query returned series for these cells, but each sample value is empty (`null` or `NaN`). | Select a longer time range.                                                                                                |
| `{n} cells have incomplete data: {q}`     | warning  | Some series of the query for these cells have empty values, so the panel shows no status.    | Select a longer time range.                                                                                                |

### Data problems: failed queries

When a query fails, the status failure and query failure merge into one problem per datasource and cause.

| Short line                                                      | Severity | Meaning                                                                | Fix                                                         |
| --------------------------------------------------------------- | -------- | ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| `{datasource} rejects query {refId}: {n} cells have no data`    | error    | The datasource did not accept the text of the query.                   | Correct the query text in panel edit.                       |
| `{datasource} stops query {refId}: {n} cells have no data`      | error    | The datasource stopped the query at its time limit or sample limit.    | Select a shorter time range.                                |
| `{datasource} is not reachable: {n} cells have no data`         | error    | Host not found, connection refused, or no network route to the server. | Check the datasource URL, server status, or network route.  |
| `{datasource} does not answer: {n} cells have no data`          | error    | The datasource did not answer in time.                                 | Make sure that the datasource server is in operation.       |
| `Datasource of query {refId} not found: {n} cells have no data` | error    | Grafana has no datasource or plugin for the query.                     | Select an available datasource for the query in panel edit. |
| `{datasource} refuses access (401): {n} cells have no data`     | error    | The datasource did not accept the credentials of Grafana.              | Correct the credentials in the datasource settings.         |
| `{datasource} refuses access (403): {n} cells have no data`     | error    | The Grafana account has no read permission on the datasource.          | Give the account permission to read.                        |
| `{datasource} server error ({status}): {n} cells have no data`  | error    | The datasource returned an HTTP 5xx server error.                      | Examine the datasource server logs.                         |
| `{datasource} cannot run query {refId}: {n} cells have no data` | error    | The datasource returned another error.                                 | Run the query in Explore to see the full error.             |
| `The panel request failed: {n} cells have no data`              | error    | The panel request failed with one error that names no query.           | Run each query in Explore to find the one that fails.       |

When several queries fail on one datasource, the short line uses `{k} queries` (or `queries`) in place of `query {refId}`. When no bound cell uses a failed query, the cell count is omitted (see `Query {refId} fails and no cell uses it` below).

The details of a failed-query problem give the cause in plain words, then the failed queries with their expressions, then the Grafana error text once, then one action. For example:

```text
VictoriaMetrics is not reachable: 2 cells have no data
Grafana cannot find the host of VictoriaMetrics.
Queries:
• query wan_tx: rate(node_network_transmit_bytes_total{device=~"pppoe|wan1"}[1m]) * 8
• query wan_rx: rate(node_network_receive_bytes_total{device=~"pppoe|wan1"}[1m]) * 8
Error: Post "http://victoriametrics:8428/api/v1/query_range": dial tcp: lookup victoriametrics: no such host
Make sure that the URL in the datasource settings is correct.
```

The expressions show with the dashboard variables applied. The macros of the datasource (for example `$__rate_interval`) stay as written. A datasource given as a variable (`${ds}`) shows the name of the datasource that the variable selects.

### Setup problems (panel edit only)

| Short line                                                       | Severity | Meaning                                                                                           | Fix                                                                                         |
| ---------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `Class "{cls}": {shortPath} is not valid`                        | error    | A class or override setting failed validation (or `Config setting {path} is not valid`).          | Correct the setting at `{path}` in the **Bindings** option.                                 |
| `Class "{cls}" extends itself in a loop`                         | error    | The `extends` chain of the class loops back to itself.                                            | Change `classes.{cls}.extends` to break the loop.                                           |
| `Class "{cls}" extends an unknown class`                         | error    | `classes.{cls}.extends` names a class that is not in `classes`.                                   | Correct the parent class name in `classes.{cls}.extends`.                                   |
| `Class "{cls}" extends a class that is not valid`                | error    | The parent class has a config error, so this class cannot bind.                                   | Correct the errors in the parent class first.                                               |
| `No cell uses class "{cls}"`                                     | warning  | No cell in the diagram has `bind="{cls}"` or uses a child class of `{cls}`.                       | Set `bind` to `{cls}` on the cells in draw.io, or remove the unused class.                  |
| `Class "{cls}" has no match rule ({n} cells)`                    | error    | Cells bind `{cls}`, and `classes.{cls}.match` is absent and not inherited.                        | Add a `match` block under `classes.{cls}.match`.                                            |
| `{n} cells use the unknown class "{bind}"`                       | error    | Cells have `bind="{bind}"`, and the config has no such class.                                     | Add `classes.{bind}` to the config, or correct `bind` on the cells.                         |
| `Override "{cellId}": the diagram has no such cell`              | warning  | The config has `overrides.{cellId}`, and the diagram has no cell with that id.                    | Remove `overrides.{cellId}` from the config.                                                |
| `Class "{cls}" uses unknown query {refId}`                       | error    | A binding names query `{refId}`, and the panel has no query with that refId.                      | Change the binding to the refId of a panel query.                                           |
| `{n} cells have no attribute "{attr}"`                           | error    | A binding reads cell attribute `{attr}`, and these cells do not have it.                          | Add `{attr}` to these cells in draw.io (or write `$__name` for Grafana global variables).   |
| `Class "{cls}": a regex is not valid ({n} cells)`                | error    | A regex matcher failed to compile in PromQL (RE2) syntax.                                         | Write the regex in PromQL (RE2) syntax.                                                     |
| `{n} cells: a link or a text has no value to show`               | warning  | A URL or title template uses `${value}` or `${labels.…}` without one `status` series per cell.    | Change `classes.{cls}.match` so that each cell gets one series.                             |
| `{n} links get no data from their source end`                    | warning  | Both link ends have identity attributes, and the default source end has no matching series.       | Set `at=target` on the links (use **Use the target end** in **Edit bindings**).             |
| `{n} cells get no data: class "{cls}", {use}`                    | warning  | A non-status binding (`text`, row, chart, `up`, or `down`) selects no series for these cells.     | Compare the labels in `match` with the cell attributes.                                     |
| `{n} cells get several series: class "{cls}", {use}`             | warning  | A binding that needs one series per cell selected more than one series.                           | Add `reduce` (`sum`, `max`, or `mean`) to the binding, or add a label to `match` for links. |
| `{n} cells: the data has no time: {q}`                           | warning  | The last value has no valid timestamp, so the panel cannot check freshness.                       | Change the query to return a time field.                                                    |
| `Query {refId} ({datasource}) fails and no cell uses it`         | warning  | An unused query returned an error (hidden while a request-wide failure shows).                    | Remove the query from the panel if the diagram does not need it.                            |
| `Query {refId} ({datasource}) has extra number columns`          | warning  | A query returned several numeric columns; the panel reads only the first one.                     | Change the query to return one number column.                                               |
| `Cannot read the data of {q}`                                    | error    | A frame failed the time series checks (for example missing time or numeric column).               | Change the query to the time series format.                                                 |
| `Query {refId} ({datasource}) returns the same series two times` | warning  | Two results share the same labels with different values at the same time.                         | Keep a label in the query that makes the series different.                                  |
| `{n} cells show "Mixed units": class "{cls}", {use}`             | warning  | Combined series have units that do not convert (only bit rates and byte rates convert).           | Set the same unit for these queries in the Grafana field options.                           |
| `{n} links have no speed from the query: class "{cls}"`          | warning  | The speed query had no usable speed; the panel falls back to `cap` or shows rate with no percent. | No action if the links are down; otherwise narrow `match` or set the speed unit to bit/s.   |
| `Link speed {attr}="{value}" is not valid ({n} cells)`           | warning  | The panel cannot read `cap` or `capacity` as a speed.                                             | Write a number with `k`, `M`, `G`, or `T` (for example `1G` or `50M/10M`) in draw.io.       |
| `{n} cells have two different link speeds`                       | warning  | Both `cap` and `capacity` exist on a cell with different speeds; the panel uses `cap`.            | Remove the attribute `capacity` in draw.io.                                                 |
| `{n} links cannot read their end devices`                        | error    | Edges cannot read their source and target cells (compressed page or damaged diagram XML).         | Open and save the diagram in draw.io, or import the `.drawio` file again.                   |
| `Link setting "{field}" has no effect on {n} cells`              | warning  | A link-only field (`up`, `down`, `capacity`, `linkLabel`, `arrow`) is set on non-link cells.      | Move `{field}` to a class that only links use.                                              |

### Messages outside the problem icon

Four messages show only in their editor views and do not count in the problem icon:

| Where it shows               | Short line                                      | Meaning and fix                                                                                               |
| ---------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Edit bindings** (report)   | `{n} series of query {refId} belong to no cell` | Some series match no cell on the diagram. Ignore this if the diagram does not show those objects.             |
| **Edit bindings** (report)   | `{n} links have no measured end`                | Neither end of these links has the attributes that `match` reads. Add the attributes in draw.io if needed.    |
| **Diagram** options          | `{n} labels use HTML text`                      | The SVG contains `<foreignObject>` HTML labels. Clear **Formatted Text** on labels in draw.io for native SVG. |
| **YAML** / **Edit bindings** | `The YAML is not valid (line {line})`           | Syntax error while editing YAML. Correct that line in the YAML editor.                                        |
