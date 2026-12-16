# Changelog

## Unreleased

- Added the **Highlight by** option (`highlightBy`, View group, default: none) and its control in the corner row (#33). A viewer selects a value of a cell attribute, for example one rack. The cells that carry the value, their ports and parts, the links that touch them and the labels of those links stay bright, and the other cells dim. An entry is an attribute name (`role`) or a scoped path (`site/room/rack`). The selection is not saved in the panel options or in the URL. See [Highlight by](docs/guide/highlight-by.md).
- **Changed:** each numeric field of a data frame is now a series, with its own labels and field config (#37). 2.0.0 read only the first numeric field of each frame and gave the warning `many-fields`; a cell that matched a later field showed no data. A frame with many numeric fields now gives the same result as the same data in split frames, so the transformation **Prepare time series** with **Multi-frame time series** is not necessary. A binding can select more series than before: examine the panels whose queries return more than one numeric field in a frame. See [Upgrade from 2.0.0: wide frames](docs/guide/bindings.md#upgrade-from-200-wide-frames).
- Removed the report entry `many-fields` and its warning (#37). A script that compares the report kind with `many-fields` must drop that case.
- The cell inspector of the bindings editor shows the field name for series that have equal labels (#37).
- Fixed: the copies of the **Hover focus** stay bright while a colour legend entry or a row of the problem list dims the diagram (#33).

## 2.0.0

- **Breaking change:** renamed the Grafana plugin ID from `simnv-drawiomap-panel` to `cloudru-drawiomap-panel` and moved the repository to `github.com/cloud-ru-tech/grafana-drawiomap-panel` (author: Cloud.ru). The 1.x `latest/download/simnv-drawiomap-panel.zip` URL returns `404` once `v2.0.0` is published (pin `v1.10.1` until you migrate). Update the unsigned allowlist, install URL, optional sandbox allowlist, and dashboard `"type"` fields, remove the old plugin directory, and restart Grafana. See [Upgrade from 1.x](docs/guide/install.md#upgrade-from-1x).
- Added **Zoom in** (`+`) and **Zoom out** (`−`) buttons grouped with **Reset zoom** in the top-left corner of the panel (#28). Each click changes the scale by 5% around the centre of the visible diagram, buttons are available from the initial view even with **Wheel zoom** turned off, and clicking the inverse step returns cleanly to the configured view. The buttons show by default on existing panels (and reserve the top-left corner row); turn off **Zoom buttons** (`zoom.controls`, View group, default on) to keep the 1.x layout. See [Zoom](docs/guide/zoom.md#live-zoom).
- Fixed plain **Wheel zoom** scaling to be proportional to normalized scroll delta (`deltaY`, handling pixel, line, and page `deltaMode`) instead of applying a fixed 1.1× factor per event (#28). Smooth-scrolling mice and drivers that split one detent into many small events now produce the same zoom as a single event of the same total delta, and zero-`deltaY` horizontal scrolls no longer zoom.

## 1.10.1

- Security: updated the bundled DOMPurify HTML and SVG sanitiser from 3.4.17 to 3.5.0 (PR #29). It closes the published DOMPurify advisories (`GHSA-hrxw-jjj6-2g2j`, `GHSA-qm7q-q8h9-jg8q`) and fixes a DOMPurify crash when an `uponSanitizeAttribute` hook removes several attributes on one node. The sanitised output of the test diagrams does not change.

## 1.10.0

- Replaced the status band above the diagram and the "N warnings" text badge with one floating **problem icon** (warning triangle with count) in the top-left corner. The icon floats over the panel so the diagram never moves when data or problems change, and it stays above a dragged legend. Its colour follows the worst severity in the list (theme error red, theme warning orange, or the panel **Stale colour** for stale only). Hover or focus shows the short lines; click, tap, or Enter pins the **problem list** with a cause-and-fix disclosure on each item and cell highlighting on hover or focus. See [Problems](docs/guide/problems.md).
- Split problems into **data problems** (shown to every viewer) and **setup problems** (shown only in panel edit). Setup-blocked cells no longer expose setup internals on hover cards in view mode. Rewrote problem and hover card texts into plain sentences with consistent wording (`Old data`, `Incomplete data`, live stale sample age at render time, merged query-failure rows with cell counts, grouped cell problems with up to 3 examples). Moved the HTML labels note (`foreignObject`) to the **Diagram** options editor.
- Changed the empty panel state in view mode to `This panel has no diagram.` while panel edit keeps the author instruction.
- Replaced the **Status summary rows** (`summary.maxRows`) option with **Show problems** (`problems.show`, View group, default on). Off hides data problems while panel edit still shows setup problems. Saved panels with `summary.maxRows: 0` read as off; any other saved value reads as on.
- Changed the items that follow the page scroll (the legend, the last data timestamp and the corner controls): a scroll frame no longer computes the style of the whole diagram again, so the page scroll stays smooth with a large diagram. The chart regions read their places one time for each scroll frame.
- Fixed the live zoom: a new width or height of the panel keeps the zoom and shows the same part of the diagram. Before, a refresh that showed or hid a page scrollbar reset the view. Only a new zoom option, a new diagram and **Reset zoom** reset the view now. See [Zoom](docs/guide/zoom.md).
- Fixed Esc with a pinned card: Esc in a field, a menu or a dialog outside the panel (also a native `<dialog>` and an alert dialog) stays with that element and does not close the card. An open problem list of another panel no longer keeps the card open.
- Changed the SVG sanitiser to remove more. From a diagram, only the `data-cell-id` and `data-meta-*` attributes stay. An SVG image keeps only a `data:` image or a `#fragment`, and an image in an HTML label keeps only a `data:image/` source. A style with an escaped or unclosed `url()` goes. See [Security](docs/security.md).
- Changed the sanitiser cache: it keeps sanitised diagrams up to 16 MiB of output. Before, the panel sanitised a diagram above about 2 MB again on each mount.
- Fixed the Grafana data links of a field in the card footer: they pass the same URL check as the `url` of a class. A `javascript:`, `data:` or unsafe `ssh://` link does not show. See [Hover card](docs/guide/hover-card.md).
- Changed the problem texts to come from one catalogue: the problem list, the match report and the YAML markers give the same short line, cause and fix for the same entry. The problem icon and each row of the list also say the severity in words for a screen reader.
- Changed the view bundle: the setup problems load in a separate chunk, in panel edit only. View mode downloads less code.
- Changed the bindings editor: it parses the YAML text one time for each edit (before: three times). An error in the editor code shows "The editor hit an error" with its message, not the message of a failed download.
- Removed the code for binding configs of versions 1 to 3. The panel reads version 4 only: another version fails validation, the diagram loads and its cells stay unbound.
- Development: `npm run test:bench` is a separate lane for the wall-clock bench caps (`DMAP_BENCH=1`), so a loaded machine does not fail the default unit suite. The import guards check the layer order of `src/` with no exceptions and reject editor code in the view chunk. `npm run check:bundle` has a gzip budget and a pinned React check. See [CONTRIBUTING.md](CONTRIBUTING.md) and [acceptance](docs/acceptance.md).

## 1.9.0

- Added the option **Draw before data** (View group, on by default). Grafana keeps the panel body empty until the first query result arrives. With the option on, the panel draws the diagram while the first query runs: bound cells show in the grey loading state, hover cards show **Loading data**, and a status binding with `missing: down` stays grey, not red, until a real result arrives. Then the cells take their data colours. Turn it off for a panel in the **View** group, or with `"drawBeforeData": false`. See [Draw before data](docs/guide/zoom.md#draw-before-data).
  - The option is best-effort. It uses internal Grafana dashboard scene objects, not a public Grafana API. When a Grafana version changes them, or the frontend sandbox blocks access to them, the panel does nothing and Grafana loads the panel as before (empty until the first result). A fast query can also return before the early draw runs.
  - A panel with no queries shows **No data**, also with the option on. A cancel of the first query in its first 200 ms keeps the loading state until the next refresh.
- Added the cells of a warning on the map: in the pinned warning list, move the pointer on a warning or focus it with Tab, and its cells stay bright while the other cells dim. The list becomes almost transparent while it lights cells, so the cells under it show. A failed query or an unknown refId lights the cells that bind it. A warning about the whole panel lights nothing. A row of the status band does the same for its cells. See [The match report](docs/guide/bindings.md#the-match-report) and [Status band](docs/guide/colours.md#status-band).
- Changed the warning count and the status band: a query that has no result yet (**Loading data**) is not a warning, and the status band does not show when loading is its only cause. So the diagram moves only when the data brings a real cause for the band. See [The match report](docs/guide/bindings.md#the-match-report) and [Status paint](docs/guide/colours.md#status-paint).
- Fixed a keyboard-focused cell that lost its focus (and its focus ring) when its status changed, for example at a refresh.
- Fixed the legend, the last data timestamp and the corner row of a panel taller than the view: they jumped up and down for a moment at the first draw and when the status band showed or changed its height (for example when the first data came).

## 1.8.0

- Added row links: a `history`, `value`, `updown` or `metadata` row can have `url` (a template, with the same check as the class `url`) and `newTab`. In a pinned card a click on the row (its label, its value or its chart) or Enter on it opens the link. The chart of a linked row shows its tooltip on mouse hover. See [Rows](docs/guide/bindings.md#rows).
- Added `ssh://` links: the `url` of a class, a `drilldown` row and a row link may use `ssh://[user@]host[:port]` (for example `ssh://admin@${key}`). The link opens the SSH client of the system, in the current tab. A user or a host that is not a plain name or address is not shown. Other schemes stay blocked, as before. See [Hover card](docs/guide/hover-card.md).
- Added `urlNewTab: false` (class) and `newTab: false` (`drilldown` row): the link of the card opens in the current tab. The default stays a new tab.
- Added the **Fit height** button: in dashboard edit mode, when the diagram leaves one grid row or more of free space in the panel, the button makes the panel lower to the diagram. See [Fit the panel height](docs/guide/zoom.md#fit-the-panel-height).
- Added the chart fields `background: none` (no panel background under the chart) and `colors` (the colours of the lines of a `history` chart or row: a CSS colour, a Grafana colour name or `light-dark(light, dark)` for the light and the dark theme). See [Chart regions](docs/guide/bindings.md#chart-regions).
- Changed the **Hover focus** option to two values with Shift. **On** (the default): the focus shows on hover; Shift over a hover card hides the card and keeps the focus; Shift with no hover card turns the focus off for the whole map while the key is down. **Off**: no focus on hover; hold Shift to see it, also for a pinned card. A panel saved with the earlier switch keeps its value.
- Changed the hover focus: a pinned card keeps the focus of its cell (the rest of the diagram stays dimmed) until the card closes. Before, the click that pinned the card cleared the focus.
- Changed the corners of the link strokes: they are now exact. The old path sampling cut each bend by up to 4 units.
- Changed for speed, with no change of what the panel shows (measured in jsdom on a map of 565 links):
  - A refresh writes only the links whose colour or status changed, and it measures again only the value labels that changed (2 text boxes instead of 1,130 for one changed link). The bind copies no history and makes one display processor per field (about a third less bind time).
  - The first placement of the value labels is 2.3 to 7.4 times faster (0.4 s instead of 2.9 s on a crowded map), with the same result.
  - A hover renders only the card, not the panel, and forces no layout. The focus makes no full scans of the diagram. **Hover focus** Off draws the focus only while Shift is held. A hover card mounts its charts after 70 ms on a cell.
  - The near-link catch checks only the links near the pointer, and a straight link needs no path sampling.
  - A pan or a zoom keeps the focus copies of a pinned card, and the chart regions read no layout on each frame of the gesture.
- Fixed the chart regions in Safari: a sparkline or a gauge stood at the wrong place and size. The charts are now HTML over the diagram, placed from the matrix of their cell, in all browsers. A link or a label that crosses the box of a chart goes under it.
- Fixed the crosshair and the values of a chart tooltip trailing the pointer, most in Safari: a pointer move now shows its sample in the same event.
- Fixed the hint of a `value` chart with no field minimum and maximum: it ran on after the value (`5.32%Set a meaningful…`). It is now a line of its own below the value, in the secondary colour; a long hint ends with an ellipsis and shows in full on hover.
- Fixed an endless loop on a link path with a number after `Z`.

## 1.7.0

- Added the **Link width** mode **Link speed**: the width of a link half shows its capacity, not its load; the colour still shows the load. By default the widths are automatic: a log scale of the link speeds on the panel, from **Link width min** (the slowest) to **Link width max** (the fastest). **Speed tiers** (for example `0: 1.5, 100M: 2.5, 1G: 4`) set the widths by hand. A half with no capacity has **Link width min**. The legend has a **Link speed** block with one line sample for each speed. The default mode **Load** draws as before. See [Link width](docs/guide/links.md#link-width).
- Added the option **Hover focus** (View group, default on). Off: nothing dims on hover; the card, the near-link catch and the hand cursor stay.
- Added the link focus: while a link is under or near the pointer, the rest of the diagram dims to about 25%. The link, its label, its value labels and the two cells that it joins (a port end with its node, and their icons) stay bright, on the light and the dark theme alike. One scrim in the page colour of the diagram covers it and copies of the kept cells lie above it: the cost grows with the kept cells, not with the size of the diagram. The focus stays when the pointer is on the link stroke or its value label. See [Hover card](docs/guide/hover-card.md#thin-links). A node under the pointer gets the same focus: the node, its links (also those on its ports) and the cells at their other ends stay bright. A port keeps its node and its own links.
- Added the panel option **Stale colour** (View group, default grey). It paints a cell or a link whose last sample is older than its freshness, its status band marker and its legend entry. Before, stale was always the palette orange; now the default is grey. The word `stale` on the hover card is grey too. A stale row of the status band and the `Stale` entry of the legend show a clock `◷`, so stale is easy to tell from no data (`?`, also grey). See [Status paint](docs/guide/colours.md#status-paint).
- Added the near-link catch: a thin link is easy to hover and tap. When no cell that opens a card is under the pointer, the panel takes the nearest link within 8 screen px for a mouse or a pen, and 16 px for a finger. The radius is the same at every zoom. Of two parallel links, the closer one wins. A node, a link label or any other cell under the pointer still wins. Only a link of the **Hover kinds** is caught. A link caught by distance gets the link focus and the hand cursor. The check runs at most once per frame and nothing runs while the pointer is still. See [Hover card](docs/guide/hover-card.md#thin-links).
- Added: the legend, the last data timestamp, the warning badge and the **Reset zoom** button stay in the visible part of a panel that is taller than the browser window or scrolled partly out of view. The bottom items move up to the bottom of the visible part; the top items move down below the Grafana header and the dashboard controls. They move with CSS `translate` on a scroll, at most once per frame, with no render. A dragged legend stays where you put it, and an open legend is no higher than the visible part. With less than 120 px of the panel in view the items stay at their corners. An embedded panel (an iframe) follows only the scroll inside its frame.
- Changed the warning badge. Its tooltip opens at once on a pointer enter or a focus, not after the delay of the browser title, and shows one short line for each warning. A click, a tap or Enter on the badge pins the list of the warnings; a warning with details (the failed queries with their expressions and the error) opens them with ▸. ✕, Esc or a click outside closes the list.
- Changed the warnings of failed queries. The badge has one warning for each datasource and cause, not the same error once for each refId. The warning names the datasource, gives the cause in plain words (host not found, connection refused, time-out, access refused, server error, query text rejected), lists each failed query with its expression (the dashboard variables applied), and gives the error text of Grafana once. A failed query that no cell uses gives a warning too, marked `(not used)`. The status band row names the datasource, for example `VictoriaMetrics is not reachable · up: 10 cells`, in place of `Query failed`. See [The match report](docs/guide/bindings.md#the-match-report).

## 1.6.0

Config version 4 does not change. A diagram that binds today binds the same series, the same halves and the same URLs after this update. The new inference only gives a value for a name that has no value today.

- Added inferred identity. A link now reads an identity name that it lacks (`key`, `port`, or any name that the `match` of a class needs) from its measured end. The panel reads a name from the cell, then from its owner chain: a port cell reads its node cell, and a shape inside a container reads the container, up to the layer. So you write `key` once on the node, `port` once on the measured port, and `bind` on the link. The link needs no copy of them. The own attribute of a link wins over the same name on its end. The attributes `bind`, `at`, `cap`, `capacity`, `id`, `label` and `pg-*` are own-only: the panel never reads them from an owner. See [Bindings](docs/guide/bindings.md#a-link-reads-its-identity-from-an-end).
- Added the measured end of a link. The panel selects it by six rules in order: `at`; no dependent use (the source); only one end gives the names; both ends give them (the source); no end gives them and the link has a part of the identity (the source, with `missing-attr`); no end gives them and the link has none (no end). `at` still overrides the inference. A directional use (`up`, `down`, an `updown` row or chart) reads the counters at the measured end; with the target as measured end, a→b takes `down`. `${key}` in a link template reads the measured end; `${from.key}` and `${to.key}` keep their meaning. A use whose `match` resolves on the link itself keeps its feed.
- Added the report entry `unmeasured-link` (information, not a warning) for a link with dependent uses and no identity: no end gives the names. The link gets no grey half and no `missing-attr`. Added the report entry `end-ambiguous`: both ends give the identity, but no dependent use selects a series at the source. Set `at=target`, or use a different attribute name for each exporter family.
- Added the capacity from the measured end port. After the capacity query, `cap` and `capacity` of the link, the panel reads `cap`, then `capacity`, of the measured end cell. A port does not read the `cap` of its node. On a port, `cap a/b` means tx/rx, so it follows the measured end. See [Links](docs/guide/links.md#capacity).
- Added the cell attribute `capacity` (the link limit in bit/s, as in the portograph contract) as a second name of `cap`. The order for a link is: the class `capacity` query, then `cap`, then `capacity`. `cap` wins when both are set; if their values differ, the report has the new entry `cap-conflict`. A `capacity` that does not parse gives `bad-cap` when `cap` is absent. The text of `bad-cap` now names the attribute.
- Added the inspector view of the identity in the split editor. For a link, it shows the measured end as a labelled line and says why the panel selected it. It shows each inherited value with the cell that gave it (**Set here** copies it to the cell), the end of each use, and the attributes of the measured end. An **Attributes** row lists the attributes of the cell, each with **Edit** and **Remove**, and an **Add attribute** field. The end buttons (**Use the target end**, **Use the source end**, **Infer the end**) always write the end that they name.
- Added key suggestions to the inspector. When a use of the selected cell has no series, the inspector looks in the data for a series that the use would match with another attribute value, and shows "Set `port` = `eth1` on …" with **Set it**. Series that no cell uses come first. A suggestion for another cell, for example the measured end port, names that cell. The suggestion follows the same identity rules as the bind.
- Added repair suggestions from unmatched series: the bind finds the identity repair for a use with no series from the series that no cell selects, and the inspector offers it. See [Bindings](docs/guide/bindings.md#key-suggestions).
- Added a starter config. An empty Bindings config (no `version`, no classes) shows a notice with **Insert a starter config**, in the Bindings option and in the split editor. The starter has `version: 4`, a class `node` with a `status`, and, for a diagram with links, a class `link` with `up` and `down` when two targets look like a pair (tx and rx, out and in, up and down). The panel never writes it on its own.
- Changed the match report: the causes are grouped. The warning badge in the panel corner, its tooltip and the report of the split editor use the same grouped causes and short use names. The bind keeps every per-path entry for YAML markers and other tools.
- Changed the ends of a link: the panel now uses the drawn ends in page 1 of the XML (`source` and `target`) before the ends that the export recorded (`pg-from`, `pg-to`). A reconnect in draw.io changes the end that gives identity and capacity. The inspector explains when a drawn end differs from its portograph end.
- Changed the hover card title and the accessible name of a link: both use the resolved link ends, not the ends at export time.
- Changed the rule for attribute names in the editor: the name is checked before case folding, so a Unicode name that folds to an ASCII name (for example the Kelvin sign) is rejected. One source of the rule serves the YAML, the **Attributes** list and the suggestions.
- Fixed the legend rows of a portograph diagram: the panel decodes the `data-meta-pg-symbol` attribute the same way as the row id, so a symbol with a special character links its row to its nodes.
- Fixed a stale chart that showed no line: the "Stale data" hint took one text line from the box, and the plot was pushed down and clipped, so a line near the bottom (for example 3 % on a 0–100 scale) was not visible. In a chart region, the title, the value line and the hint are now one fixed line each (the label ends with an ellipsis when it is too long, the value keeps its width; the full text stays in the page text and in the title attribute), and the plot gets the rest of the box. A box with less than 12 px left for the plot shows the text only and draws no plot; if the value line and the hint do not fit in two lines, the hint ends the value line. In the hover card, the hint is in the row head, in the secondary colour, and the plot keeps the whole chart box.
- Changed the demo dashboard: its nodes and measured ports carry the identity (`key` on the node, `port` on the port), and its links need only `bind`. The demo uses the portograph 0.2.0 layout.

## 1.5.3

- Fixed the right click in the draw.io editor in Safari on macOS. A quick two-finger tap on the trackpad panned the canvas with each later pointer move, and the menu opened only on the next right click. Safari sends that tap as a right press with no release. The editor frame now adds the missing release, so the menu opens at once. A right-button drag still pans.
- Fixed the stored diagram XML of the draw.io editor: a save, an import and pasted XML stored page 1 compressed, so **Set bind and key** and **Assign class** in the split editor failed with "Open the diagram in draw.io once and save it", and a new save did not help. The panel now inflates the pages of the export before it stores the diagram, so the SVG and the XML come from one snapshot of the editor. A diagram that an older version stored: open it in draw.io once and save it.
- Fixed the split editor for diagrams with draw.io HTML labels (the default for a hand-drawn diagram): the outline of a selected or highlighted cell showed as two bars at the sides of the diagram, a box select took every cell with a label, the count badges sat at the corner of the diagram, and a zoom to the highlighted cells showed the whole diagram. An HTML label fills the whole diagram in the SVG, so the box of its cell did too. The editor now uses the box of what the cell draws: its shape and the content of its label (text, images, tables). The outlines follow a zoom, a pan and a write of a cell attribute. Diagrams without HTML labels do not change. An outline is now drawn above the diagram: it keeps its full opacity when the legend dims the cell, and it shows above a chart region.
- Fixed the keyboard focus on a cell with a draw.io HTML label, in the panel and in the split editor: the focus ring of the browser showed as two bars at the sides of the diagram, and a card that Enter pinned opened at the bottom of the diagram. A ring in the theme colour now shows around the cell, also on a selected cell in the split editor, after a click and then a key, and during a zoom with the wheel. A linked legend row of the diagram shows the same ring, and no browser ring. The pinned card opens below the cell.
- The draw.io editor gives up on an export with no reply in 60 s and says so. The last saved diagram stays. A save during an export waits, and its export starts after the reply (the editor runs one export at a time).
- Added the guide page [First diagram](docs/guide/first-diagram.md): draw two nodes and a link by hand in the bundled editor, bind them to queries and check the colours.

## 1.5.2

- Security: updated the bundled DOMPurify HTML and SVG sanitiser from 3.2.6 to 3.4.17. It fixes several published sanitiser advisories. The sanitised output of the test diagrams does not change.
- Changed the build tools: create-plugin 8.0.2, Vitest 4 and the other development dependencies. The source code of the plugin does not change. `npm audit` has no critical findings. The remaining findings are listed in `docs/security.md`.
- Added a troubleshooting section to the install guide (`docs/guide/install.md`). In `allow_loading_unsigned_plugins`, put no spaces after the commas: Grafana does not remove them, and then it does not load the plugin.
- The development stack: `docker compose up` stops with a message when `dist/` has no built plugin. Before, every Grafana showed "Panel plugin not found".

## 1.5.1

- Added support for Grafana 12.3. The plugin needs Grafana `>=12.3.0` (it needed `>=12.4.0`). It builds against `@grafana/*` 12.4.13 and the 12.3.11 types also compile. The test stack has Grafana 12.3.11 and runs the `matrix` e2e project on it (`npm run e2e:12.3`). Restart Grafana after you install this version: `plugin.json` changed.
- Fixed the question "Discard changes?" of the split editor: it had no accessible name on Grafana 12.3. A screen reader now reads its title on 12.3, 12.4 and 13.2.

## 1.5.0

- Changed the docs. The README is now short. The option reference moved to `docs/guide/`. The development notes moved to `CONTRIBUTING.md`. The plugin catalogue shows the README and four screenshots (`info.screenshots` in `plugin.json`). The build rewrites the relative links of `dist/README.md` to absolute URLs of the release tag.
- Added the last data timestamp: the time of the newest sample of the panel data, at the bottom of the panel beside the legend. The text has the date with the year, the time and the UTC offset in the dashboard time zone, for example `2026-10-31 14:32:05 +01:00`. Its tooltip says "Last data timestamp" and gives the time zone name and the age. The new option **Show last data timestamp** (`legend.timestamp`, group **Legend**) is on by default, also for saved panels without it. The timestamp and the legend share the bottom row and never overlap at their start places, also on a narrow panel and on a phone.
- Changed the **Zoom**, **Align** and legend **Corner** options to rows of icon buttons with tooltips. They fit the narrowest options pane. The saved values do not change.
- Renamed the **Open editor** button of the **Diagram** options to **Edit in draw.io**. A panel without a diagram still shows **New diagram**.
- Changed the match report of the split editor: one tab for each class, and a tab **Not in a class** for the other entries. The tab label counts the entries. The cursor in a class and a selected cell open the tab of their class. The arrow keys, Home and End move between the tabs.
- Changed the size of the **Edit bindings** dialog to the size of the draw.io dialog: 96 % of the window width and 94 % of its height, in the middle. A phone still shows a full-screen sheet.
- Made each data refresh faster. The panel reads one series of one frame with no copy and no sort, and it skips the alignment of a link direction with one series. It computes the expected sample step once for each query, not once for each cell. On a diagram with 100 links and 1,000 points for each series, the bind takes about 16 ms instead of about 190 ms.
- Made the link overlay faster. The drawn width of a link half moves in steps of a quarter unit (the configured minimum and maximum stay exact), so a small change of the load does not compute the arrow outline again. The geometry caches have a size limit: a dashboard that stays open for days no longer uses more memory with each refresh. A link value label keeps its place when its text changes by less than one grid step.
- Made pan and zoom smoother. A pan or a wheel zoom writes the view directly and updates the panel state only at the end of the gesture. One observer for each chart layer replaces one observer for each chart. With 20 sparklines a wheel step takes about 2 ms instead of about 31 ms.
- Made the first paint of a large diagram faster. A diagram larger than 256 KB is prepared after the first frame, and the panel stays empty until the diagram is ready. The panel never shows one diagram with the bindings of another.
- Made the draw.io editor open faster: the panel preloads the editor scripts. A cold open takes about 0.5 s instead of about 0.9 s on the test stack. The editing code loads only when a user edits, and the panel no longer needs the `zod` library, so a dashboard viewer downloads about 18 % less plugin code (`module.js`, about 85 KB instead of about 104 KB with gzip).
- Made the split editor faster on large diagrams: a click changes only the cells that change. The editor reads the YAML 150 ms after the last keystroke, and at once on blur, Apply, Ctrl+S and close. The **Bindings** YAML box of the options pane still stores each valid keystroke at once.
- Made the plugin zip smaller: about 19 MB instead of about 22.6 MB. The vendor script removes the draw.io files that the embedded editor never loads (development bundles, standalone copies of libraries that the main editor bundle already contains, and the language files: the embedded editor has no language menu).
- Fixed the hover card and the phone sheet: the value line of a combined up/down row no longer clips at the right edge. A line that is too wide wraps between the up and the down part. The row title stays visible.
- Cleaned the demo dashboard: the L3 panel has an empty match report (it had 15 warnings) and no cell without data. The offline LTE modem is the one down cell, and its link is not bound: it is drawn grey and idle. The generator writes only the series that the cells select, and the `dmap_v4_*` series for both routers.

## 1.4.0

- Added the class and cell override field `arrow`: `point`, `triangle` or `none`. A subclass inherits the style through `extends`.
- Changed the default link head to `point`. Its base equals the drawn stroke width and has no wings. Saved configs that omit `arrow` use this default.
- Set `arrow: triangle` to keep the head with wings used before 1.4.0. Set `arrow: none` for a flat end with no direction mark.
- The split editor completes the `arrow` key and its values. Hover text explains each style and the default.
- The match report flags `arrow` on a node class. Link labels reserve the selected head shape, including a bent point.

## 1.3.1

- Changed the link load scale of the colour legend: its threshold steps show as one bar with a segment of the same width for each step, hard colour stops between the segments and the step values under the bar. Before, each step was a separate swatch (`< 60%`, `≥ 60%`, `≥ 85%`). Each segment still highlights the links of its step on hover, on focus and on a tap. The collapsed chip shows the same hard stops. The link load bar no longer merges with a status block that has the same steps.

## 1.3.0

This version removes the option `legend.maxBlocks`. The panel ignores a saved value.

- Changed the colour legend: blocks with the same content (the same texts and colours in the same order, the same gradient) merge into one block. Its title lists the queries, joined with a middle dot (`·`) between spaces. The pointer or the focus on an entry highlights the cells of all these queries.
- Changed the title of a status block in the legend: it is the **Display name** of the field config, else the query name (refId). Before, it could be the name of one series from the legend format, for example `scrape_up node-rtr-a`.
- Removed the legend option **Maximum scales** (`legend.maxBlocks`) and its `+N more` line. The legend shows all blocks and scrolls.
- The **Edit bindings** button in the panel corner shows its text next to the link icon.
- The **Edit bindings** button of the options pane moved from the **Diagram** group to the **Bindings** group, above the YAML.
- Link value labels use a font size of 9 (was 8): no text that the panel draws on the diagram is smaller than 9. The labels hide below 7 CSS px per glyph, as before, so they now show from a view scale of 7/9.

## 1.2.2

- Fixed links that Safari stopped drawing after the dashboard was open for a long time with the tab in the background (both halves and the arrow heads went, and came back later or on a reload). Each link with a value label on its stroke had an SVG `<mask>` that cut the stroke under the text, and only such links went. The cut is now a gap in the dash pattern of the half: no mask, no `url(#id)` reference.

## 1.2.1

- Fixed link value labels that stood far from their link. On a short link a label stands beside the arrow head of its half as it is drawn, not beyond the widest head: at a low load it is 8 units nearer, and it moves out when the head grows. When the text of a link or another obstacle sends one half away from its stroke, the other half stays on its own stroke if it is free there.
- Fixed a false `class-no-cells` warning for a base class when a cell binds a class that extends it, directly or through a chain.
- Fixed a second XML declaration in the saved diagram after a write in the split editor in Chromium: the browser serializer writes the declaration of the document, and the panel added the saved one again. Draw.io and `gen_drawiomap pull` refuse such a document.

## 1.2.0

The 1.1.0 tag comes first: do not release 1.2.0 before it.

- Added a split bindings editor with a live diagram, match report and cell inspector. Open it with **Edit bindings**.
- The cursor in the YAML highlights the affected cells. A click on a cell opens its inspector and moves the cursor to its class or override.
- The inspector writes `bind` and `key` for one cell. **Assign class** sets `bind` on several selected cells and keeps their keys.
- On an edge, **key is at the target** sets or clears `at=target`. On a generated panel the inspector warns that the generator writes `at` again.
- The writes change page 1 of the diagram, in XML and SVG. They need an uncompressed page 1.
- **Undo** and **Redo** keep up to 50 diagram versions. **Apply** saves the config and the diagram together. A save in another tab shows a conflict banner.

## 1.1.0

Binding model v4. This is the first version that reads the v4 config. A config of version 3 or older binds nothing: the diagram renders, the panel shows one note, and you write the config again as version 4 (or regenerate it). There is no migration. Regenerate the dashboards of a generator in the same change as this release.

- A cell joins a class with its attribute `bind`. The attributes `key`, `port` and others select the series of the cell, with a matcher (`=`, `!=`, `=~`, `!~`, a list) in a fixed regex dialect. The classes and the cell overrides are in the panel option `config`. See [Bindings](docs/guide/bindings.md).
- The status colour and text of a cell are the exact colour and text of the field config of the `status` query. A healthy value can keep the drawn colour with the colour `transparent`. A missing value is grey "no data", never a good state.
- A link takes `up` and `down` queries for its two halves; the attribute `at=target` flips them. The capacity of a link is a `capacity` query, else the attribute `cap` (`1G`, `50M/10M`), else none. The field Max is no longer a capacity.
- A `history` row or chart draws up to 8 lines in one Y range and then "+N more". A `value` chart is a bar gauge. A cell turns stale on the clock when its newest sample is too old, with no new data.
- The match report names the cells with no series, the series with no cell and each config error with its YAML path. The warning badge shows its count.
- New option **Bindings**: a YAML editor for the config. It loads in its own chunk, so view mode loads no YAML parser. The panel stores the config as JSON; YAML comments are not kept.
- A dashboard variable in a link keeps its place: the panel encodes each cell value and each bare `$name`, and `${name:format}` selects a Grafana format (`${job:queryparam}`).
- The panel reads page 1 of a diagram only, and binds page 1 only.
- Removed: the bindings popup, the pattern selectors, the named queries, the combined row, the `display` settings and the v3 config. The popup results are archived in `docs/archive/acceptance-v3-popup.md`.

## 1.0.0

Initial release.

- Removed the rules of version 1 (the `rules` option and the Legacy rules editor). A saved value loads; the panel ignores it and shows one warning. See [Bindings](docs/guide/bindings.md).
- A shape binding with an explicit `shape.target` colours the node icon, the shape or its outline by the value, with the colours of the field config. Without a target the colour changes nothing, as before.
- The arrow head of a link half grows with its drawn width (8 by 8 up to a 2-unit half; above, each unit of width adds 2 to the base and 0.5 to the length), and the stroke stops under the head, so a busy link keeps a visible direction. The split, the label obstacles and the mask are fixed for `linkWidth.max`: a width change on a refresh moves no label. The label obstacle is the triangle of the widest head, and a label on a link too short for any spot beside the stroke stands beyond the wings of the widest head.
- The status paints the element: a device with a status that is not normal gets a border and a tint in the status colour, a link gets its stroke in it. The `! down` markers on the elements are gone; the hover card shows the state and its reason as its first row. See [Colours, status and legend](docs/guide/colours.md).
