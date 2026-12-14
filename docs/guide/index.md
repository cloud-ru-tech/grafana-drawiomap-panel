# draw.io map panel guide

The panel shows a draw.io diagram as a network weathermap. Queries of the panel colour and label the cells.

"draw.io" is a trademark of JGraph Ltd. This plugin is not affiliated with JGraph Ltd or with the draw.io project.

## How it works

View mode loads no draw.io code. The panel stores the diagram XML and the SVG that draw.io exported. The panel shows the SVG and writes colours into it.

The panel removes every `<style>` element from the SVG. It keeps only the `--ge-*` colour variables of the draw.io auto theme (for example the label background), so they follow the Grafana light or dark theme. See [Theme variables](../security.md#theme-variables-of-the-svg).

## Pages

- [Install](install.md): zip, Grafana CLI, Docker, manual install.
- [First diagram](first-diagram.md): draw two nodes and a link by hand, bind them to queries, check the colours.
- [Bindings](bindings.md): import a diagram, join cells to queries, classes, match, templates, rows, the match report.
- [Colours, status and legend](colours.md): field config colours, status paint, legend, last data timestamp.
- [Problems](problems.md): the problem icon, problem list, data and setup problems, problem reference.
- [Links](links.md): capacity, arrow styles, link value labels.
- [Hover card](hover-card.md): the card, which cells open it, card titles.
- [Zoom](zoom.md): zoom options, live zoom, minimum scale, draw before data.
- [Highlight by](highlight-by.md): highlight the devices of one rack, room or role, and their links.
- [Editor](editor.md): the bundled draw.io editor.

## Grafana 12 and 13

The plugin supports Grafana `>=12.3.0` and builds against `@grafana/*` 12.4.x. The tested versions are 12.3, 12.4 and 13.3. React comes from Grafana (it is not bundled). The current checks and the tested matrix are in [acceptance](../acceptance.md), Part 1. The dated records of earlier runs, also on 13.2, are in Part 2 of that file. [Authoring compatibility](../research/authoring-compatibility.md) is historical research of 2026-10-18 on Grafana 12.4 and 13.2.

## Known limits

- No signing and no catalogue entry.
- No rules embedded in the diagram (`pg-rules`).
- No animated flow.
- No diagrams loaded from a URL.
- No multi-page diagrams. The panel renders page 1 and binds page 1 only. The **Diagram** options show a warning when you import or paste a file with several pages.
- The panel reads the portograph contract version 1 only (`pg-schema="1"` on the root cell). A diagram with a higher version shows a warning in the **Diagram** options; the panel reads its cells as version 1. A diagram without `pg-schema` is not a portograph export: the panel ignores its `pg-kind`, `pg-id`, `pg-from` and `pg-to` attributes. The cells join a class with `bind`, and the ends of its edges come from the `source` and `target` of the stored XML.
- The frontend sandbox, the Grafana CSP and a sub-path are separate checks, outside the normal test matrix. [Acceptance](../acceptance.md), "Isolation checks", has the commands and the recorded runs.
- Panel edit can run the panel queries many times. This is not the panel: in the VictoriaMetrics datasource plugin (seen with 0.26.1), each query editor calls `onRunQuery` when it mounts and starts a label lookup. A panel with N VictoriaMetrics targets runs all its queries N+1 times when panel edit opens. The target JSON has no workaround.
