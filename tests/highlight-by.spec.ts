import fs from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import type { BindingConfig } from '../src/config/v4';
import { inspector, openSplitEditor, popupCell } from './authoring-controls';
import { expect, promTarget, test } from './authoring-fixtures';

/*
 * The Highlight by control on the synthetic L1 demo: the nodes carry site, room, location, rack and role
 * (fixtures/demo/demo-l1.yaml). rack-14 is in site-01 / room-01 (rtr-a, sw-a1) and in site-02 / room-02 (rtr-b, sw-b).
 */

/** The status of four nodes (bind=node); hv-b has no series: one data problem. */
const BOUND = ['rtr-a', 'hv-a', 'rtr-b', 'hv-b'];
const svg = BOUND.reduce(
  (text, n) => text.replace(`data-cell-id="pg-node~${n}"`, `data-cell-id="pg-node~${n}" data-meta-bind="node"`),
  fs.readFileSync('fixtures/demo/svg/demo-l1.svg', 'utf8')
);
const xml = fs.readFileSync('fixtures/demo/demo-l1.drawio', 'utf8');
const SHOTS = process.env.DMAP_SCREENSHOTS; // a directory: write the screenshots there

const config: BindingConfig = {
  version: 4,
  classes: { node: { match: { job: 'job' }, status: 'up', missing: 'nodata' } },
  overrides: {},
};
const targets = [
  promTarget(
    'up',
    ['rtr-a', 'hv-a', 'rtr-b'].map((n) => `label_replace(vector(1), "job", "node-${n}", "", "")`).join(' or ')
  ),
];
const fieldConfig = {
  defaults: {
    unit: 'none',
    thresholds: {
      mode: 'absolute',
      steps: [
        { value: -Infinity, color: 'red' },
        { value: 1, color: 'green' },
      ],
    },
  },
  overrides: [],
};
const ENTRIES = ['role', 'site/room/rack'];
const RACK_B = 'rack-14 · site-02 / room-02';

const hits = (panel: Locator) =>
  panel
    .locator('g.dmap-legend-hit[data-cell-id^="pg-node~"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-cell-id')!).sort());
const opacity = (panel: Locator, id: string) =>
  panel.locator(`g[data-cell-id="${id}"]`).evaluate((el) => Number(getComputedStyle(el).opacity));
const trigger = (panel: Locator) => panel.getByTestId('dmap-highlight-by-trigger');
/** The distance in px from the centre of the trigger icon to the centre of the trigger box, x and y. */
const iconOffset = (panel: Locator) =>
  trigger(panel).evaluate((button) => {
    const box = button.getBoundingClientRect();
    const icon = button.querySelector('svg')!.getBoundingClientRect();
    return [
      icon.left + icon.width / 2 - (box.left + box.width / 2),
      icon.top + icon.height / 2 - (box.top + box.height / 2),
    ];
  });

async function choose(page: Page, panel: Locator, label: string) {
  await trigger(panel).click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
  await expect(page.getByTestId('dmap-highlight-by-list')).toHaveCount(0);
}

/** The selection of rack-14 in site-02 / room-02 shows: its nodes, ports and links bright, the rest dim. */
async function expectRackB(panel: Locator) {
  await expect(panel.locator('svg.dmap-legend-active')).toHaveCount(1);
  await expect.poll(() => hits(panel)).toEqual(['pg-node~rtr-b', 'pg-node~sw-b']);
  await expect(panel.locator('g.dmap-legend-hit[data-cell-id^="pg-port~sw-b~"]').first()).toBeAttached();
  await expect(panel.locator('g.dmap-legend-hit[data-cell-id^="pg-link~"]')).not.toHaveCount(0);
  await expect.poll(() => opacity(panel, 'pg-node~sw-b')).toBe(1);
  await expect.poll(() => opacity(panel, 'pg-node~hv-b2')).toBeLessThan(0.5);
  await expect.poll(() => opacity(panel, 'pg-node~rtr-a')).toBeLessThan(0.5);
}
async function expectNone(panel: Locator) {
  await expect(panel.locator('svg.dmap-legend-active')).toHaveCount(0);
}

test.use({ viewport: { width: 1440, height: 1000 } });

test('select a value, keep it through a refresh, give way to the legend and the problem list, clear it', async ({
  page,
  createDiagram,
  gotoDashboardPage,
}) => {
  const uid = await createDiagram(config, {
    svg,
    xml,
    height: 22,
    refresh: '5s',
    targets,
    fieldConfig,
    options: { highlightBy: ENTRIES, legend: { show: true, corner: 'bottom-right', collapsed: false } },
  });
  await gotoDashboardPage({ uid });
  const panel = page.getByTestId('dmap-panel');
  await expect(trigger(panel)).toBeVisible();
  await expect(trigger(panel)).toHaveAccessibleName('Highlight by');
  await expectNone(panel);
  // no selection: the icon only, a box of the same size as a zoom button; the tooltip names it
  await expect(trigger(panel)).toHaveText('');
  const box = (await trigger(panel).boundingBox())!;
  const zoom = (await panel.getByTestId('dmap-zoom-in').boundingBox())!;
  expect([box.width, box.height]).toEqual([zoom.width, zoom.height]);
  const icon = (await trigger(panel).locator('svg').boundingBox())!;
  const zoomIcon = (await panel.getByTestId('dmap-zoom-in').locator('svg').boundingBox())!;
  expect([icon.width, icon.height]).toEqual([zoomIcon.width, zoomIcon.height]);
  // the icon is in the centre of the box
  const [dx, dy] = await iconOffset(panel);
  expect(Math.abs(dx)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(dy)).toBeLessThanOrEqual(0.5);
  await trigger(panel).hover();
  await expect(page.getByRole('tooltip')).toHaveText('Highlight by');
  if (SHOTS) {
    await page.getByTestId('dmap-corner').screenshot({ path: `${SHOTS}/closed.png` });
  }
  await page.mouse.move(0, 0);

  // the list groups the values by entry; rack-14 shows twice, with its site and room
  await trigger(panel).click();
  const list = page.getByTestId('dmap-highlight-by-list');
  await expect(list.getByRole('group')).toHaveCount(2);
  // the heading of the list is its name; it is not an item
  await expect(page.getByRole('menu', { name: 'Highlight by' })).toBeVisible();
  await expect(list.getByText('Highlight by', { exact: true })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'Highlight by' })).toHaveCount(0);
  await expect(page.getByRole('menuitemradio', { name: /^rack-14 · / })).toHaveCount(2);
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/open.png` });
  }
  await page.getByRole('menuitemradio', { name: RACK_B, exact: true }).click();
  await expectRackB(panel);
  await expect(trigger(panel)).toHaveAccessibleName(`Highlight by: ${RACK_B}`);
  // a wide panel shows the whole label: the room tells the two rack-14 apart
  const text = trigger(panel).locator('span span');
  expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // icon, then the value, with the same space on the left and the right
  const [left, right] = await trigger(panel).evaluate((button) => {
    const box = button.getBoundingClientRect();
    return [
      button.querySelector('svg')!.getBoundingClientRect().left - box.left,
      box.right - button.lastElementChild!.getBoundingClientRect().right,
    ];
  });
  expect(Math.abs(left - right)).toBeLessThanOrEqual(0.5);
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/selected.png` });
  }

  // a refresh keeps it
  const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/api/ds/query'));
  await (await refreshed).finished();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await expectRackB(panel);

  // a legend entry takes over, and the selection comes back after it
  const entry = panel.getByTestId('dmap-legend').getByTestId('dmap-legend-entry').filter({ hasText: '≥ 1' });
  await entry.hover();
  await expect.poll(() => hits(panel)).toEqual(['pg-node~hv-a', 'pg-node~rtr-a', 'pg-node~rtr-b']);
  await page.mouse.move(1, 1);
  await expectRackB(panel);

  // a problem row takes over, and the selection comes back after it
  await panel.getByTestId('dmap-problem-icon').click();
  const row = page.getByTestId('dmap-problem-item').filter({ hasText: 'no data' });
  await row.hover();
  await expect.poll(() => hits(panel)).toEqual(['pg-node~hv-b']);
  if (SHOTS) {
    // the problem highlight dims a group title next to a bright frame too (finding 7 of the review)
    await panel.screenshot({ path: `${SHOTS}/problem-row.png` });
  }
  await page.mouse.move(1, 1);
  await expectRackB(panel);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dmap-problem-list')).toHaveCount(0);
  await expectRackB(panel);

  // a long list ends at the visible bottom of the panel
  await trigger(panel).click();
  const listBox = (await list.boundingBox())!;
  const panelBox = (await panel.boundingBox())!;
  expect(listBox.y + listBox.height).toBeLessThanOrEqual(panelBox.y + panelBox.height);
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);

  // Tab goes from the trigger to Clear with no stop between; Esc on Clear clears
  await expect(trigger(panel)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(panel.getByTestId('dmap-highlight-by-clear')).toBeFocused();
  await page.keyboard.press('Escape');
  await expectNone(panel);
  await expect(trigger(panel)).toBeFocused();
  await choose(page, panel, RACK_B);

  // Clear
  await panel.getByTestId('dmap-highlight-by-clear').click();
  await expectNone(panel);
  await expect(trigger(panel)).toBeFocused();

  // keyboard: Arrow down opens, the type-ahead and Enter select, Esc on the closed trigger clears
  await page.keyboard.press('ArrowDown');
  await expect(list).toBeVisible();
  // the type-ahead goes to the first rack-14 (site-01), Arrow down to the next one
  await page.keyboard.type('rack-14');
  await expect(page.getByRole('menuitemradio', { name: /^rack-14 · site-01/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expectRackB(panel);
  await expect(trigger(panel)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitemradio', { name: RACK_B })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expectRackB(panel);
  await expect(trigger(panel)).toBeFocused();
  await expect(trigger(panel)).toHaveAttribute('data-dmap-own-escape', '');
  await page.keyboard.press('Escape');
  await expectNone(panel);
});

// @matrix: the list is a Grafana Menu, a surface that can differ between Grafana versions
test(
  'with a pinned card, Esc on the trigger clears only the selection; the next Esc closes the card',
  { tag: '@matrix' },
  async ({ page, createDiagram, gotoDashboardPage }) => {
    const uid = await createDiagram(config, {
      svg,
      xml,
      height: 22,
      targets,
      fieldConfig,
      options: { highlightBy: ENTRIES },
    });
    await gotoDashboardPage({ uid });
    const panel = page.getByTestId('dmap-panel');
    await choose(page, panel, RACK_B);
    await expectRackB(panel);
    // a click on a dimmed node pins its card: the dim does not take the pointer
    await panel.locator('g[data-cell-id="pg-node~rtr-a"]').click();
    const card = page.getByRole('dialog');
    await expect(card).toBeVisible();
    await expectRackB(panel);
    await trigger(panel).focus();
    await page.keyboard.press('Escape');
    await expectNone(panel);
    await expect(card).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
  }
);

test('two panels hold their own selections; a panel without the option has no control', async ({
  page,
  createDiagram,
  gotoDashboardPage,
}) => {
  const panel = (title: string) => ({
    config,
    title,
    svg,
    xml,
    targets,
    fieldConfig,
    options: title === 'plain' ? {} : { highlightBy: ENTRIES },
  });
  const uid = await createDiagram(config, {
    height: 14,
    panels: [panel('first'), panel('second'), panel('plain')],
  });
  await page.setViewportSize({ width: 1440, height: 1400 });
  await gotoDashboardPage({ uid });
  const panels = page.getByTestId('dmap-panel');
  await expect(panels).toHaveCount(3);
  const [first, second, plain] = [panels.nth(0), panels.nth(1), panels.nth(2)];
  await expect(trigger(first)).toBeVisible();
  await expect(trigger(second)).toBeVisible();
  await expect(plain.getByTestId('dmap-highlight-by')).toHaveCount(0);

  await choose(page, first, RACK_B);
  await expectRackB(first);
  await expectNone(second);
  await choose(page, second, 'hypervisor');
  await expect.poll(() => hits(second)).toEqual(['pg-node~hv-a', 'pg-node~hv-b', 'pg-node~hv-b2']);
  await expectRackB(first);
  await expectNone(plain);

  // a pinned card in the second panel; Esc on the trigger of the first clears only its selection
  await second.locator('g[data-cell-id="pg-node~rtr-a"]').click();
  const card = page.getByRole('dialog');
  await expect(card).toBeVisible();
  await trigger(first).focus();
  await page.keyboard.press('Escape');
  await expectNone(first);
  await expect(card).toBeVisible();
  await expect.poll(() => hits(second)).toEqual(['pg-node~hv-a', 'pg-node~hv-b', 'pg-node~hv-b2']);
});

// @matrix: the option editor is a Grafana MultiCombobox, a surface that differs between Grafana versions
test(
  'the option editor picks, takes a scoped path, refuses a bad entry; removing the entry clears the selection',
  { tag: '@matrix' },
  async ({ page, createDiagram, gotoPanelEditPage }) => {
    const uid = await createDiagram(config, { svg, xml, targets, fieldConfig, options: { highlightBy: ENTRIES } });
    await gotoPanelEditPage({ dashboard: { uid }, id: '1' });
    const panel = page.getByTestId('dmap-panel');
    await choose(page, panel, RACK_B);
    await expectRackB(panel);
    // the entry site/room/rack leaves the option: its chip has a remove button
    // Grafana 13.3 writes the slashes of the chip name as HTML entities: match the ends of the name only
    await page.getByRole('button', { name: /^Remove site.*room.*rack$/ }).click();
    await expectNone(panel);
    await expect(trigger(panel)).toHaveAccessibleName('Highlight by');

    // the label of the option names the input
    const input = page.getByRole('combobox', { name: 'Highlight by' });
    await expect(input).toBeVisible();

    // an attribute of the diagram from the list; the root-only `datasource` is not offered
    await input.click();
    await input.fill('loc');
    await page.getByRole('option', { name: 'location', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove location' })).toBeVisible();
    await input.fill('datasource');
    await expect(page.getByRole('option', { name: 'datasource', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // a bad entry shows its problem and is not saved; the problem goes when the input changes
    // Grafana 12.3 takes a typed value only from its "Use custom value" option, not from a bare Enter
    await input.fill('pg-kind');
    await page.getByRole('option', { name: /custom value/i }).click();
    await expect(
      page.getByText('"pg-kind": The name pg-kind is reserved. The panel or draw.io owns it.')
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /^Remove pg-kind$/ })).toHaveCount(0);
    await input.fill('room');
    await expect(page.getByText(/The name pg-kind is reserved/)).toHaveCount(0);
    await input.fill('');
    await page.keyboard.press('Escape');

    // a typed scoped path, saved in its canonical text
    await input.fill('Site / Location');
    await page.getByRole('option', { name: /custom value/i }).click();
    await expect(page.getByRole('button', { name: /^Remove site.*location$/ })).toBeVisible();
    await page.keyboard.press('Escape');
  }
);

test('a diagram edit in the bindings editor that removes the value clears the selection', async ({
  page,
  createDiagram,
  gotoPanelEditPage,
}) => {
  const uid = await createDiagram(config, { svg, xml, targets, fieldConfig, options: { highlightBy: ENTRIES } });
  await gotoPanelEditPage({ dashboard: { uid }, id: '1' });
  const view = page.getByTestId('dmap-panel').first();
  // access-point: the role of ap-a only
  await choose(page, view, 'access-point');
  await expect.poll(() => hits(view)).toEqual(['pg-node~ap-a']);
  const dialog = await openSplitEditor(page);
  await popupCell(dialog, 'pg-node~ap-a').click();
  const panel = inspector(dialog);
  await panel.getByRole('button', { name: 'Edit role', exact: true }).click();
  await panel.getByRole('textbox', { name: 'Value of role' }).fill('wireless');
  await panel.getByRole('button', { name: 'Save role', exact: true }).click();
  await expect(popupCell(dialog, 'pg-node~ap-a')).toHaveAttribute('data-meta-role', 'wireless');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expectNone(view);
  await expect(trigger(view)).toHaveAccessibleName('Highlight by');
  await trigger(view).click();
  await expect(page.getByRole('menuitemradio', { name: 'wireless', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'access-point', exact: true })).toHaveCount(0);
});

for (const columns of [3, 6]) {
  test(`at a narrow panel (${columns} grid columns) the control overlaps no other control`, async ({
    page,
    createDiagram,
    gotoDashboardPage,
  }) => {
    const uid = await createDiagram(config, {
      svg,
      xml,
      width: columns,
      height: 12,
      targets,
      fieldConfig,
      options: { highlightBy: ENTRIES, legend: { show: true, corner: 'bottom-right', collapsed: true } },
    });
    await gotoDashboardPage({ uid });
    const panel = page.getByTestId('dmap-panel');
    await expect(panel.getByTestId('dmap-problem-icon')).toBeVisible();
    await choose(page, panel, RACK_B);
    const boxes = await Promise.all(
      [
        'dmap-zoom-controls',
        'dmap-problem-icon',
        'dmap-highlight-by-trigger',
        'dmap-highlight-by-clear',
        'dmap-legend',
        'dmap-last-data',
      ].map(async (id) => {
        // Only a control that shows counts. In a narrow panel the last-data stamp can have no room and stays hidden
        // (visibility: hidden, `stampCorner`); its box is then still in the layout, on the legend. That depends on the
        // text width: the digits of the time and the font rendering (Linux draws it wider than macOS).
        const control = panel.getByTestId(id);
        return { id, box: (await control.isVisible()) ? await control.boundingBox() : null };
      })
    );
    const shown = boxes.filter((b) => b.box);
    expect(shown.map((b) => b.id)).toEqual(expect.arrayContaining(['dmap-highlight-by-trigger', 'dmap-legend']));
    const outer = (await panel.boundingBox())!;
    for (const [i, a] of shown.entries()) {
      // inside the panel
      expect(a.box!.x, a.id).toBeGreaterThanOrEqual(outer.x - 0.5);
      expect(a.box!.x + a.box!.width, a.id).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
      for (const b of shown.slice(i + 1)) {
        const apart =
          a.box!.x + a.box!.width <= b.box!.x + 0.5 ||
          b.box!.x + b.box!.width <= a.box!.x + 0.5 ||
          a.box!.y + a.box!.height <= b.box!.y + 0.5 ||
          b.box!.y + b.box!.height <= a.box!.y + 0.5;
        expect(apart, `${a.id} and ${b.id}`).toBe(true);
      }
    }
    // a narrow panel with a selection: the icon only, in the centre of the box
    if (columns === 3) {
      await expect(trigger(panel)).toHaveText('');
      const [dx, dy] = await iconOffset(panel);
      expect(Math.abs(dx)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(dy)).toBeLessThanOrEqual(0.5);
    }
    if (SHOTS) {
      await panel.screenshot({ path: `${SHOTS}/narrow-${columns}.png` });
    }
  });
}

test('Hover focus on a dimmed node of a selection shows the node and its links in full above the scrim', async ({
  page,
  createDiagram,
  gotoDashboardPage,
}) => {
  const uid = await createDiagram(config, {
    svg,
    xml,
    height: 22,
    targets,
    fieldConfig,
    options: { highlightBy: ENTRIES },
  });
  await gotoDashboardPage({ uid });
  const panel = page.getByTestId('dmap-panel');
  await choose(page, panel, RACK_B);
  await expectRackB(panel);
  await panel.locator('g[data-cell-id="pg-node~rtr-a"]').hover();
  await expect(panel.locator('svg.dmap-link-focus')).toHaveCount(1);
  const layer = panel.locator('g.dmap-link-focus-layer');
  // the copies keep the classes of their cells, also the dim mark, and still show in full
  await expect(layer.locator('.dmap-legend-member').first()).toBeAttached();
  const opacities = await layer
    .locator('.dmap-legend-member')
    .evaluateAll((els) => els.map((el) => Number(getComputedStyle(el).opacity)));
  expect(opacities.every((o) => o === 1)).toBe(true);
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/hover-focus.png` });
  }
  // the pointer leaves: the selection shows again
  await page.mouse.move(1, 1);
  await expect(panel.locator('svg.dmap-link-focus')).toHaveCount(0);
  await expectRackB(panel);
});

test('with no room below the trigger, the list opens above it, inside the panel', async ({
  page,
  createDiagram,
  gotoDashboardPage,
}) => {
  // a narrow, low panel: the corner row wraps, the trigger is on a lower line,
  // and the panel ends at the trigger: the only room is above it
  const uid = await createDiagram(config, {
    svg,
    xml,
    width: 2,
    height: 4,
    targets,
    fieldConfig,
    options: { highlightBy: ENTRIES, legend: { show: false } },
  });
  await gotoDashboardPage({ uid });
  const panel = page.getByTestId('dmap-panel');
  await expect(trigger(panel)).toBeVisible();
  await trigger(panel).click();
  const list = page.getByTestId('dmap-highlight-by-list');
  await expect(list).toBeVisible();
  const listBox = (await list.boundingBox())!;
  const triggerBox = (await trigger(panel).boundingBox())!;
  const panelBox = (await panel.boundingBox())!;
  expect(listBox.y + listBox.height).toBeLessThanOrEqual(triggerBox.y);
  expect(listBox.y).toBeGreaterThanOrEqual(panelBox.y);
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  // the focus is on an item that is in full view: below the heading and inside the list box
  await expect(page.getByRole('menuitemradio').first()).toBeFocused();
  const heading = list.getByText('Highlight by', { exact: true });
  const inView = async () => {
    const item = (await list.locator('[role="menuitemradio"]:focus').boundingBox())!;
    const head = (await heading.boundingBox())!;
    const box = (await list.boundingBox())!;
    expect(item.y).toBeGreaterThanOrEqual(head.y + head.height - 0.5);
    expect(item.y + item.height).toBeLessThanOrEqual(box.y + box.height + 0.5);
  };
  await inView();
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/low-panel.png` });
  }
  // the list is longer than its room: it scrolls under a heading that stays; End and Home keep the item in view
  expect(
    await list.evaluate(
      (el) => el.scrollHeight > el.clientHeight || el.lastElementChild!.scrollHeight > el.lastElementChild!.clientHeight
    )
  ).toBe(true);
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitemradio').last()).toBeFocused();
  await inView();
  await page.keyboard.press('Home');
  await expect(page.getByRole('menuitemradio').first()).toBeFocused();
  await inView();
});

test('at the right edge of the window the list moves left: it stays in the window and does not cut a value', async ({
  page,
  createDiagram,
  gotoDashboardPage,
}) => {
  const uid = await createDiagram(config, {
    svg,
    xml,
    x: 21,
    width: 3,
    targets,
    fieldConfig,
    options: { highlightBy: ENTRIES, legend: { show: false } },
  });
  await gotoDashboardPage({ uid });
  const panel = page.getByTestId('dmap-panel');
  await trigger(panel).click();
  const list = page.getByTestId('dmap-highlight-by-list');
  await expect(list).toBeVisible();
  const box = (await list.boundingBox())!;
  const view = page.viewportSize()!;
  // the Grafana Menu is an inline block as wide as its longest value: the fixed list does not shrink at the edge
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width);
  // no value is cut: the text of each item fits its box
  const cut = await list
    .locator('[role="menuitemradio"] span')
    .evaluateAll((spans) => spans.filter((s) => s.scrollWidth > s.clientWidth + 1).map((s) => s.textContent));
  expect(cut).toEqual([]);
  await expect(page.getByRole('menuitemradio', { name: RACK_B })).toBeVisible();
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/right-edge.png` });
  }
});
