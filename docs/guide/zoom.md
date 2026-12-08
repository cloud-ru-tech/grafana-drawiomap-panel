# Zoom

The options are in the **View** group of the panel options. **Zoom** and **Align** are rows of icon buttons, so that they fit in a narrow options pane. Move the pointer on an icon, or focus it, to see its name and meaning.

| Option               | Meaning                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zoom: Fit            | The whole diagram fits in the panel. This is the default.                                                                                                                                                                                                                                                                                                                                                   |
| Zoom: Fit width      | The diagram has the panel width. The panel scrolls vertically.                                                                                                                                                                                                                                                                                                                                              |
| Zoom: Original       | The diagram has its original size.                                                                                                                                                                                                                                                                                                                                                                          |
| Zoom: Custom, Zoom % | The diagram has the size that you set in percent.                                                                                                                                                                                                                                                                                                                                                           |
| Minimum scale        | Fit and Fit width only. Do not shrink below this scale in Fit modes; the panel scrolls instead. 1 = 100%. Default 0: off. See [Minimum scale](#minimum-scale).                                                                                                                                                                                                                                              |
| Align                | Fit only. **Top** (default): when the panel is taller than the diagram, the diagram is at the top. **Center**: it is in the middle. The diagram is always centred horizontally.                                                                                                                                                                                                                             |
| Wheel zoom           | The mouse wheel zooms the view proportionally to the scroll delta. Off by default.                                                                                                                                                                                                                                                                                                                          |
| Drag pan             | A mouse drag moves the view. Off by default.                                                                                                                                                                                                                                                                                                                                                                |
| Zoom buttons         | Show **Zoom in** (`+`) and **Zoom out** (`−`) buttons in the top-left corner of the panel from the initial view, even when **Wheel zoom** is off. On by default.                                                                                                                                                                                                                                            |
| Link width           | What the link width shows: **Load** (default) or **Link speed** (the capacity: a log scale of the speeds on the panel, or **Speed tiers**). See [Link width](links.md#link-width).                                                                                                                                                                                                                          |
| Link width min, max  | The range of the link width in diagram units (it grows and shrinks with the zoom). In **Load** mode the width grows with the load. In **Link speed** mode **min** is the slowest link of the panel and a link with no capacity, and **max** the fastest (hidden and not used with **Speed tiers**). The head size follows the width and the class field `arrow`. See [Arrow styles](links.md#arrow-styles). |
| Speed tiers          | **Link speed** mode only. Empty (default): automatic widths. Or `speed: width` pairs, for example `0: 1.5, 100M: 2.5, 1G: 4, 10G: 5.5`. See [Link width](links.md#link-width).                                                                                                                                                                                                                              |
| Hover focus          | The rest of the diagram dims around the link or the node under the pointer. **On** (default; Shift over a card hides the card, Shift with no hover card hides the focus) or **Off** (the focus only while Shift is held). See [Thin links](hover-card.md#thin-links).                                                                                                                                       |
| Hover kinds          | The cell kinds that open a card (see [Which cells open a card](hover-card.md#which-cells-open-a-card)). Default: node, link, port, other.                                                                                                                                                                                                                                                                   |
| Show problems        | Show the problem icon for data problems in the top-left corner of the panel (see [Problems](problems.md)). Default on. Off hides data problems; panel edit still shows setup problems.                                                                                                                                                                                                                      |
| Stale colour         | The colour of a cell or a link whose last sample is older than its freshness. The problem icon (when stale only) and the legend use it too (see [Status paint](colours.md#status-paint)). Default: grey.                                                                                                                                                                                                    |
| Draw before data     | Draw the diagram with grey cells before the first query result (best-effort). On by default. See [Draw before data](#draw-before-data).                                                                                                                                                                                                                                                                     |

## Live zoom

You can zoom and pan the view of the panel. The live zoom does not change the saved panel options.

| Gesture                            | Result                                                                                                                                                                                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zoom buttons (`+` / `−`)           | Zooms in or out by 5% per click around the centre of the visible diagram. Available from the initial view when **Zoom buttons** is on, even with **Wheel zoom** off.                                                         |
| Pinch with two fingers             | Zooms around the point between the fingers. A move of the two fingers pans.                                                                                                                                                  |
| One finger, at the configured zoom | Scrolls the page, or the panel when it scrolls. A tap opens the card.                                                                                                                                                        |
| One finger, when zoomed            | Pans the view. A tap (less than 6 px of movement) opens the card. On a chart region, it reads the chart values and does not pan.                                                                                             |
| Trackpad pinch (Ctrl+wheel)        | Zooms around the pointer. This is always on.                                                                                                                                                                                 |
| Mouse wheel                        | Zooms proportionally to the scroll delta when **Wheel zoom** is on (smooth-scrolling drivers that split one detent into smaller events give the same zoom for the same total scroll). Else it scrolls the panel or the page. |
| Mouse drag                         | Pans when the view is zoomed, or at all times when **Drag pan** is on. This also applies to a drag that starts on a chart region.                                                                                            |

The scale stays between 0.2× and 10× of the configured zoom. **Zoom in** (`+`) and **Zoom out** (`−`) sit in a compact group in the top-left corner of the panel, above the legend, and disable at the 10× and 0.2× limits. When the view is not at the configured zoom, **Reset zoom** joins the group. The top-right corner stays free for the Grafana panel menu button. The problem icon sits next to the zoom group. Click or tap **Reset zoom** to go back to the configured zoom; a panel that scrolls goes back to its top-left corner. A new **Zoom** option or a new diagram also resets the view. A new panel size does not: the same part of the diagram shows in the new panel size, and the **Reset zoom** button stays. So a refresh that shows or hides a scrollbar of the page keeps your zoom.

The panel sets `touch-action: pan-x pan-y` at the configured zoom: one finger scrolls the page, and the browser does not pinch-zoom the page over the panel. When the view is zoomed, the panel sets `touch-action: none` and takes all touches. A two-finger `touchmove` calls `preventDefault()`, so the page does not scroll while you pinch.

![Zoomed view with the reset button](images/zoomed-reset-button.png)

## Minimum scale

A large sheet in a narrow panel can make the labels too small to read. For example, a 1900 px sheet in an 860 px panel shows 11 px labels at 5 px. Set **Minimum scale** to keep the labels readable:

```json
{ "zoom": { "mode": "fit-width", "minScale": 1.3 } }
```

- The panel calculates the Fit or Fit width scale as usual. When that scale is less than **Minimum scale**, the panel uses **Minimum scale**.
- When the diagram is then larger than the panel, the panel scrolls horizontally, vertically or in the two directions. The diagram starts at the top-left corner. When the diagram is narrower than the panel, it stays centred horizontally.
- Fit width with a minimum scale: the diagram height is the sheet height × the scale.
- The problem icon floats in the top-left corner and does not scroll with the diagram. Cards open at the pointer also after a scroll.
- At the configured zoom, the mouse wheel and one finger scroll the panel. At the end of the panel, the page scrolls. The live zoom works as before: the **Reset zoom** button goes back to the minimum scale view.
- 0 (the default) turns the option off.

## Fit the panel height

Grafana sets the height of a panel in the dashboard grid. No panel option can set this height. Only the **Fit height** button changes it, and only in dashboard edit mode. When the diagram leaves one grid row (38 px) or more of free space in the panel, the button shows in the top-left corner:

- The button makes the panel lower by the free rows, never lower than 2 rows. The panels below move up. Save the dashboard to keep the new height. The undo of the dashboard editor does not undo the fit: drag the panel back, or discard the changes.
- The panel counts the free space at the configured zoom (Fit, Fit width, Original or Custom), without a live zoom. A diagram that fills the height in Fit (the free space is on the sides) gives no free rows. A horizontal scroll bar counts as used space. With **Align** set to center, the free space is half above and half below the diagram.
- The legend, the last-data time and the corner row lie over the diagram area. When the legend is in a bottom corner of the free space, it can lie over the diagram after the fit.
- There is no button in view mode, in panel edit, in View panel, and for a repeated panel: in these places the size of the panel is not the size of its grid item.

The button writes the new height to the grid item of this panel in the scene objects of the Grafana dashboard. They are not a public API of Grafana. The button fails closed: when a Grafana version has these objects in another form, or the panel cannot find its own grid item, the button does not show and the panel writes nothing.

## Draw before data

By default, Grafana keeps the panel body empty until the first query result arrives. With **Draw before data** on (the default), the panel shows the diagram while the first query runs:

- Bound cells show in the grey loading state. Hover cards show **Loading data**. A status binding with `missing: down` stays grey until a real query result arrives.
- A query that has no result yet is never a problem, so the problem icon does not show while **Loading data** is the only state. Because the problem icon floats, the diagram never moves when the data arrives. The grey cells, the Grafana loading bar and the hover cards show the load.
- A panel with no queries shows **No data**, also with the option on.
- A panel below the visible part of the dashboard can also draw its diagram at page load, in the grey loading state. Grafana runs its query only when you scroll to it, so the cells stay grey until then. On a dashboard with many large diagrams below the fold, this moves their draw time to the page load.
- A known limit: when you cancel the first query in its first 200 ms, the cells stay in the loading state until the next refresh.
- The option is best-effort. A fast query can still return and mount the panel before the early draw runs.
- The option uses internal Grafana dashboard scene objects, not a public Grafana API. When a Grafana version changes those internals, or when the frontend sandbox blocks access to them, the panel does nothing and falls back to the normal Grafana loading behaviour.
- To turn it off for a panel, open the **View** group in the panel options and turn off **Draw before data** (or set `"drawBeforeData": false` in the panel options JSON).
