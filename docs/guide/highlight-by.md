# Highlight by

The **Highlight by** control lets a viewer highlight the devices that share a value of a cell attribute, for example all devices in one rack, and the links that touch them. The rest of the diagram dims. The layout, the zoom and the live colours do not change.

The control uses only the attributes that are in the diagram. It needs no inventory service and no extra query.

## The option

The option **Highlight by** is in the **View** group of the panel options. It is a list of **highlight entries**. Each entry is one of these:

| Entry            | Meaning                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `role`           | An attribute name. Each value of `role` in the diagram is one choice.                                                                                         |
| `site/room/rack` | A scoped path. The last name (`rack`) is the attribute. The names before it are parent attributes: two racks with the same name in two rooms are two choices. |

The list offers the attribute names of the current diagram that can give a choice: names that are valid entries, on cells that are not canvas cells. You can also type an entry, for example a scoped path. The order of the list is the order of the groups in the control.

Rules for an entry:

- Each name starts with a letter or `_`, then letters, digits, `_` or `-`. The panel saves the names in lower case.
- A reserved name (`id`, `label`, `placeholders`, a name that starts with `pg-` or `xml`) is not an entry. The option shows the problem and does not save the entry.
- An entry with no value in the diagram gives no group.

The default is an empty list. Then the panel shows no control and does no work for it. A dashboard saved without the option loads with no change.

## Which cells carry a value

- A cell carries a value only in its **own** attributes. A cell does not inherit an attribute from a container or from the diagram.
- The parent names of a scoped path are attributes of the **same** cell. A `room` that only a container carries is not a scope value of the cells in the container.
- An empty value is no value.
- The canvas cells (the root cell, the layers, the portograph canvas and its layers) carry no value. For example, the diagram-level `site` of a portograph export is on the root cell and gives no choice.
- A plain draw.io group (`style=group`) is not a canvas cell. It carries its own value, and its members stay bright with it.

A cell that carries the entry attribute but lacks a parent attribute still gets its own choice. Its label shows `(no <name>)` for the missing parent, for example `rack-20 · site-02 / (no room)`.

## The control

The control is in the row of the top-left corner of the panel, next to the zoom buttons and the problem icon. It shows in view mode and in panel edit. It does not show when no entry has a value in the diagram.

- With no selection, the trigger is the eye icon only, with the size of the zoom buttons. Its tooltip and its accessible name are **Highlight by**.
- With a selection, the trigger shows the eye icon and the selected value. It takes the width that the corner row has free, up to about 48 characters. A longer value, or a value on a panel with less free width, ends in an ellipsis. The tooltip and the accessible name of the trigger give the full value. A panel narrower than 160 px shows only the eye icon.
- A click on the trigger opens the list. The heading **Highlight by** is the first line of the list. It does not scroll with the values: a long list scrolls below it. It is not a value. The list has one group for each entry. A value that repeats in its entry shows its parent values: `rack-14 · site-01 / room-01`. The list opens below the trigger and ends at the visible bottom of the panel: a long list scrolls in it. When the room below holds the heading and less than three values, and the room above the trigger in the panel is larger, the list opens above the trigger. When the panel has no room for the heading and one value, the list does not open. The list stays inside the width of the browser window.
- Select a value: its cells stay bright, and the other cells dim.
- **Clear** (the `×` button next to the trigger) removes the selection. It shows only while a value is selected.

Keyboard:

| Key                                | Result                                                                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tab                                | Goes to the trigger, then to **Clear**.                                                                                                                      |
| Enter, Space or Arrow down         | Opens the list on the selected value, or on the first value.                                                                                                 |
| Arrow up, Arrow down, Home, End    | Move in the list.                                                                                                                                            |
| Letters                            | Go to the next value that starts with the typed text (type-ahead). There is no filter box.                                                                   |
| Space in the list                  | Selects the value. During a type-ahead (less than 0.6 s after a letter), Space is part of the typed text and does not select.                                |
| Enter                              | Selects the value and closes the list.                                                                                                                       |
| Esc or Tab in the list             | Closes the list. The selection does not change. The focus goes back to the trigger.                                                                          |
| Esc on **Retry**                   | The list did not load: the control shows "The Highlight by list did not load." and **Retry**. Esc closes this state, and the focus goes back to the trigger. |
| Esc on the trigger or on **Clear** | Clears the selection. With a pinned card, in this panel or in another panel, this Esc clears only the selection; the next Esc closes the card.               |

## What stays bright

For a selected value, these cells stay bright:

- The cells that carry the value.
- Their parts: the icon, the icon tile and the description of a portograph node.
- The ports of a matching node. In a plain draw.io diagram: the cells inside a matching container.
- Each link with an end on a matching cell, or on a port or a child of one. The label of the link stays bright too: the portograph link label, or the label cell that is a child of the edge in a plain draw.io diagram.
- A link or a port that carries the value itself.

A group frame that holds a bright cell stays bright, but its title is a cell of its own and dims, as for a problem row of the problem list. The node at the far end of a link dims. The colours of the bright cells do not change, and the hover card, the click and the **Hover focus** work on the whole diagram, also on a dimmed cell.

A plain draw.io diagram (no `pg-schema`) works too: the ends of an edge come from the `source` and `target` of the stored XML, as for the bindings.

## The selection

- The selection is for one panel in one browser tab. The panel does not save it in the dashboard or in the URL. Two panels on one dashboard have their own selections.
- A data refresh keeps it.
- A temporary highlight comes first: a row of the problem list, a legend row of the diagram, or an entry of the colour legend under the pointer. When it ends, the selection shows again. The **Hover focus** shows above the selection while the pointer is on a cell.
- When the diagram or the option changes and the selected value is not there any more, the panel clears the selection. While a large diagram still builds, the selection stays.

## Example

The synthetic L1 demo (`fixtures/demo/demo-l1.yaml`) gives its devices a synthetic inventory in the node `meta`:

```yaml
meta: { site: site-02, room: room-02, location: zone-01, rack: rack-14, role: leaf }
```

`rack-14` is in two sites and rooms. With the entries `role` and `site/room/rack`, the control has two groups. The group `site/room/rack` has the values `rack-14 · site-01 / room-01` and `rack-14 · site-02 / room-02`.
