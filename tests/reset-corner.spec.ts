import { type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type { BindingConfig } from '../src/config/v4';
import { expect, test } from './authoring-fixtures';

/**
 * The reset-zoom button sits in the top-left corner. Grafana puts the panel menu button in the top-right corner of a
 * panel (over the content when the panel has no title), so the button must not touch it. The top-left stack is the
 * reset button, the problem icon and the legend (corner top-left).
 */

type Box = { x: number; y: number; width: number; height: number };
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const box = async (locator: Locator) => (await locator.boundingBox())!;

/**
 * A copy of the demo dashboard (its legend has colour blocks) with a status band (two nodes without data), a warning
 * (an override of a cell that the diagram does not have). It has one panel for each legend corner, one below the
 * other, so one page load checks all corners. A panel title is `<title> <corner>`, or empty when `title` is empty.
 * Returns the uid.
 */
async function cornerDashboard(request: APIRequestContext, uid: string, title: string, corners: readonly string[]) {
  const demo = await (await request.get('/api/dashboards/uid/drawiomap-demo')).json();
  const panel = demo.dashboard.panels.find((p: { id: number }) => p.id === 1);
  // The demo config, plus two nodes that select no series (grey, a band row) and an override of a cell that the
  // diagram does not have (a warning).
  const demoConfig: BindingConfig = panel.options.config;
  const noData = { match: { key: 'job="${key}-no-data"' } };
  const config: BindingConfig = {
    ...demoConfig,
    overrides: {
      ...demoConfig.overrides,
      'pg-node~net-a': noData,
      'pg-node~net-b': noData,
      'pg-node~gone': {},
    },
  };
  const options = (corner: string) => ({
    ...panel.options,
    config,
    zoom: { mode: 'fit', percent: 100, wheel: false, pan: true, align: 'top' },
    legend: { show: true, corner },
  });
  const dashboard = {
    ...demo.dashboard,
    id: null,
    uid,
    title: uid,
    refresh: '',
    panels: corners.map((corner, i) => ({
      ...panel,
      id: i + 1,
      title: title && `${title} ${corner}`,
      gridPos: { x: 0, y: i * 14, w: 24, h: 14 },
      options: options(corner),
    })),
  };
  const response = await request.post('/api/dashboards/db', { data: { dashboard, overwrite: true } });
  expect(response.ok(), await response.text()).toBe(true);
  return uid;
}

async function zoomIn(page: Page, stage: Locator) {
  const b = await box(stage);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.keyboard.down('Control');
  for (let i = 0; i < 5; i++) {
    await page.mouse.wheel(0, -20);
  }
  await page.keyboard.up('Control');
}

/** The reset button must not touch the panel menu, the problem icon or the legend in the given corner. */
async function checkCorner(page: Page, index: number, corner: string, title: string) {
  const panel = page.getByTestId('dmap-panel').nth(index);
  const legend = panel.getByTestId('dmap-legend');
  const icon = panel.getByTestId('dmap-problem-icon');
  const zoomInBtn = panel.getByRole('button', { name: 'Zoom in' });
  const zoomOutBtn = panel.getByRole('button', { name: 'Zoom out' });
  const reset = panel.getByRole('button', { name: 'Reset zoom' });
  await expect(legend).toHaveAttribute('data-dmap-corner', corner);
  // the legend starts as a chip: open it, the largest case for the overlap checks
  await legend.getByRole('button', { name: 'Legend' }).click();
  await expect(legend.getByTestId('dmap-legend-block').first()).toBeVisible();
  await expect(icon).toBeVisible();
  await expect(zoomInBtn).toBeVisible();
  await expect(zoomOutBtn).toBeVisible();
  const viewBox = () => panel.locator('svg').first().getAttribute('viewBox');
  const base = await viewBox();

  await zoomIn(page, panel.getByTestId('dmap-stage'));
  await expect(reset).toBeVisible();
  // the hover shows the panel menu button of Grafana; the other panels show theirs only on their own hover
  const menu = page.getByRole('button', { name: /^Menu for panel/ }).and(page.locator(':visible'));
  const p = await box(panel);
  await page.mouse.move(p.x + p.width - 60, p.y + 8);
  await expect(menu).toBeVisible();

  const zi = await box(zoomInBtn);
  const zo = await box(zoomOutBtn);
  const r = await box(reset);
  const i = await box(icon);
  const m = await box(menu);
  const l = await box(legend);
  const at = `${corner}, ${title ? 'titled panel' : 'panel without title'}`;
  expect(intersects(zi, m), `zoom in vs panel menu (${at})`).toBe(false);
  expect(intersects(zo, m), `zoom out vs panel menu (${at})`).toBe(false);
  expect(intersects(r, m), `reset vs panel menu (${at})`).toBe(false);
  expect(intersects(i, m), `problem icon vs panel menu (${at})`).toBe(false);
  expect(intersects(l, m), `legend vs panel menu (${at})`).toBe(false);
  expect(intersects(r, i), `reset vs problem icon (${at})`).toBe(false);
  expect(intersects(zi, l), `zoom in vs legend (${at})`).toBe(false);
  expect(intersects(zo, l), `zoom out vs legend (${at})`).toBe(false);
  expect(intersects(r, l), `reset vs legend (${at})`).toBe(false);
  expect(intersects(i, l), `problem icon vs legend (${at})`).toBe(false);
  // the top-left corner: inside the panel, left of the menu
  expect(zi.x, at).toBeGreaterThanOrEqual(p.x);
  expect(r.x, at).toBeGreaterThanOrEqual(p.x);
  expect(r.x + r.width, at).toBeLessThan(m.x);
  // the panel title area is above the panel: the button stays inside the panel
  expect(r.y, at).toBeGreaterThanOrEqual(p.y);
  if (title) {
    const heading = await box(page.getByRole('heading', { name: `${title} ${corner}` }));
    expect(r.y, at).toBeGreaterThanOrEqual(heading.y + heading.height);
  }
  // touch targets
  expect(zi.width, at).toBeGreaterThanOrEqual(32);
  expect(zi.height, at).toBeGreaterThanOrEqual(32);
  expect(zo.width, at).toBeGreaterThanOrEqual(32);
  expect(zo.height, at).toBeGreaterThanOrEqual(32);
  expect(r.width, at).toBeGreaterThanOrEqual(32);
  expect(r.height, at).toBeGreaterThanOrEqual(32);
  expect(i.width, at).toBeGreaterThanOrEqual(32);
  expect(i.height, at).toBeGreaterThanOrEqual(32);
  // the tooltip and the label
  await expect(reset).toHaveAttribute('aria-label', 'Reset zoom');
  await reset.hover();
  await expect(page.getByRole('tooltip').filter({ hasText: 'Reset zoom' })).toBeVisible();

  // it works: a click restores the default view
  await reset.click();
  await expect(reset).toHaveCount(0);
  expect(await viewBox()).toBe(base);
}

// One dashboard with a panel for each legend corner (and one dashboard with titled panels): a page load for each
// corner and title would cost more than the checks.
for (const title of ['', 'Reset corner test']) {
  test(`the reset button clears the panel menu, the problem icon and the legend in every corner (${title ? 'titled panels' : 'panels without title'})`, async ({
    page,
    request,
    gotoDashboardPage,
  }, testInfo) => {
    const uid = await cornerDashboard(request, `rc-${testInfo.workerIndex}-${Date.now()}`, title, CORNERS);
    try {
      // Grafana mounts a panel below the fold only when it scrolls into view. A tall viewport shows all four at once.
      await page.setViewportSize({ width: 1280, height: 2400 });
      await gotoDashboardPage({ uid });
      for (const [index, corner] of CORNERS.entries()) {
        await test.step(corner, () => checkCorner(page, index, corner, title));
      }
    } finally {
      await request.delete(`/api/dashboards/uid/${uid}`);
    }
  });
}

test('in panel edit the edit-bindings button joins the reset button and the problem icon in the corner without overlap', async ({
  page,
  request,
  gotoPanelEditPage,
}, testInfo) => {
  const uid = await cornerDashboard(request, `rce-${testInfo.workerIndex}-${Date.now()}`, '', ['bottom-right']);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoPanelEditPage({ dashboard: { uid }, id: '1' });
    const panel = page.getByTestId('dmap-panel');
    const icon = panel.getByTestId('dmap-problem-icon');
    const edit = panel.getByTestId('dmap-edit-bindings');
    const reset = panel.getByRole('button', { name: 'Reset zoom' });
    await zoomIn(page, panel.getByTestId('dmap-stage'));
    await expect(reset).toBeVisible();
    await expect(icon).toBeVisible();
    await expect(edit).toBeVisible();
    const [r, b, e] = [await box(reset), await box(icon), await box(edit)];
    expect(intersects(r, b), 'reset vs problem icon').toBe(false);
    expect(intersects(r, e), 'reset vs edit').toBe(false);
    expect(intersects(b, e), 'problem icon vs edit').toBe(false);
    // the order of the stack: reset, problem icon, edit
    expect(b.x).toBeGreaterThan(r.x);
    expect(e.x).toBeGreaterThan(b.x);
    expect(e.width).toBeGreaterThanOrEqual(32);
    expect(e.height).toBeGreaterThanOrEqual(32);
    // a visible text title, not a tooltip only
    await expect(edit).toHaveText('Edit bindings');
    // a narrow panel: the row wraps and every item stays inside the panel
    await page.setViewportSize({ width: 820, height: 900 });
    await expect.poll(async () => (await box(panel)).width).toBeLessThan(560);
    // a new panel size keeps the live zoom: the reset button stays, with no new zoom
    await expect(reset).toBeVisible();
    const narrow = await box(panel);
    for (const [name, item] of [
      ['reset', reset],
      ['problem icon', icon],
      ['edit', edit],
    ] as const) {
      const b = await box(item);
      expect(b.x, `${name}: left edge`).toBeGreaterThanOrEqual(narrow.x);
      expect(b.x + b.width, `${name}: right edge`).toBeLessThanOrEqual(narrow.x + narrow.width);
    }
    if (process.env.DMAP_SCREENSHOTS) {
      await panel.screenshot({ path: testInfo.outputPath('corner-narrow.png') });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    // the button opens the split editor with the stored config in the code box
    await edit.click();
    const popup = page.getByTestId('dmap-bindings-popup');
    await expect(popup).toBeVisible();
    await expect(popup.getByTestId('data-testid Code editor container').locator('.view-lines')).toContainText(
      'version: 4',
      { timeout: 30_000 }
    );
  } finally {
    await request.delete(`/api/dashboards/uid/${uid}`);
  }
});

test('the problem icon shows every problem at once on a pointer enter, with no native title', async ({
  page,
  request,
  gotoDashboardPage,
}, testInfo) => {
  const uid = await cornerDashboard(request, `rcw-${testInfo.workerIndex}-${Date.now()}`, '', ['bottom-right']);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoDashboardPage({ uid });
    const panel = page.getByTestId('dmap-panel').first();
    const icon = panel.getByTestId('dmap-problem-icon');
    await expect(panel).toHaveAttribute('data-dmap-patched', /[1-9]/);
    await expect(icon).toBeVisible();
    await expect(icon).not.toHaveAttribute('title', /.*/);
    // Under load the data and the icon count can still change for some frames: measure an icon whose box and label
    // stay the same over two frames.
    const stable = await page.evaluate(
      () =>
        new Promise<{ label: string; x: number; y: number; width: number; height: number }>((resolve) => {
          let last = '';
          const step = () => {
            const el = document.querySelector('[data-testid="dmap-panel"] [data-testid="dmap-problem-icon"]');
            const r = el?.getBoundingClientRect();
            const label = el?.getAttribute('aria-label') ?? '';
            const now = el && r ? JSON.stringify([label, r.x, r.y, r.width, r.height]) : '';
            if (now && now === last) {
              resolve({ label, x: r!.x, y: r!.y, width: r!.width, height: r!.height });
              return;
            }
            last = now;
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        })
    );
    const count = Number(stable.label.match(/^(\d+) problem/)![1]);
    const b = stable;
    await page.mouse.move(b.x - 20, b.y - 20);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    // At once, not after the delay of a native title: the tooltip is there and placed within a few frames after the
    // pointer entered.
    const shown = await page.evaluate(
      () =>
        new Promise<{ visible: boolean; frames: number; lines: string[] }>((resolve) => {
          let frames = 0;
          const step = () =>
            setTimeout(() => {
              frames++;
              const tip = document.querySelector<HTMLElement>('[data-testid="dmap-problem-tooltip"]');
              const r = tip?.getBoundingClientRect();
              const visible =
                !!tip && !!r && r.width > 0 && r.height > 0 && getComputedStyle(tip).visibility !== 'hidden';
              if (visible || frames >= 4) {
                resolve({
                  visible,
                  frames,
                  lines: tip ? Array.from(tip.children).map((line) => line.textContent ?? '') : [],
                });
              } else {
                requestAnimationFrame(step);
              }
            });
          requestAnimationFrame(step);
        })
    );
    expect(shown.visible, `tooltip visible within 4 frames (${shown.frames})`).toBe(true);
    expect(shown.lines).toHaveLength(count);
    for (const line of shown.lines) {
      expect(line.trim()).not.toBe('');
    }
    await page.mouse.move(b.x - 20, b.y - 20);
    await expect(page.getByTestId('dmap-problem-tooltip')).toHaveCount(0);
  } finally {
    await request.delete(`/api/dashboards/uid/${uid}`);
  }
});
