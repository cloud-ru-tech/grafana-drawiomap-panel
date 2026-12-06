import fs from 'node:fs';
import path from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import type { ConfigV4 } from '../src/model/v4';
import { expect, test } from './authoring-fixtures';

const SHOT_DIR = path.join('test-results', 'problem-icon');

/** Hold every /api/ds/query request until release() runs so pre-data assertions cannot race the backend. */
async function holdQueries(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { held: 0, release };
  await page.route('**/api/ds/query*', async (route) => {
    state.held++;
    await gate;
    await route.continue().catch(() => {});
  });
  return state;
}

/**
 * A copy of the demo dashboard with two data problems (`lte` down, two `net-*` nodes with no data) and one setup
 * problem (an override of a cell that the diagram does not have).
 */
async function createProblemDashboard(
  request: APIRequestContext,
  uid: string,
  extraOptions: Record<string, unknown> = {}
) {
  const demo = await (await request.get('/api/dashboards/uid/drawiomap-demo')).json();
  const panel = demo.dashboard.panels.find((p: { id: number }) => p.id === 1);
  const demoConfig: ConfigV4 = panel.options.config;
  const noData = { match: { key: 'job="${key}-no-data"' } };
  const config: ConfigV4 = {
    ...demoConfig,
    overrides: {
      ...demoConfig.overrides,
      'pg-node~net-a': noData,
      'pg-node~net-b': noData,
      'pg-node~gone': {},
    },
  };
  const dashboard = {
    ...demo.dashboard,
    id: null,
    uid,
    title: uid,
    refresh: '',
    panels: [
      {
        ...panel,
        gridPos: { x: 0, y: 0, w: 24, h: 16 },
        options: {
          ...panel.options,
          config,
          legend: { show: true, corner: 'bottom-right' },
          ...extraOptions,
        },
      },
    ],
  };
  const response = await request.post('/api/dashboards/db', { data: { dashboard, overwrite: true } });
  expect(response.ok(), await response.text()).toBe(true);
  return String(panel.id);
}

test('the diagram top does not move between first paint and data; setup problems show only in panel edit', async ({
  gotoDashboardPage,
  gotoPanelEditPage,
  page,
  request,
}, testInfo) => {
  const uid = `picon-layout-${testInfo.workerIndex}-${Date.now()}`;
  const panelId = await createProblemDashboard(request, uid);
  const held = await holdQueries(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoDashboardPage({ uid });
    const panel = page.getByTestId('dmap-panel').first();
    const stage = panel.getByTestId('dmap-stage');
    const svg = stage.locator('svg').first();
    await expect(svg).toBeVisible();
    await expect.poll(() => held.held).toBeGreaterThan(0);

    // First paint before data: no problem icon, no status band.
    await expect(panel.getByTestId('dmap-problem-icon')).toHaveCount(0);
    await expect(panel.getByTestId('dmap-status-band')).toHaveCount(0);
    const stageTopBefore = (await stage.boundingBox())!.y;
    const svgTopBefore = (await svg.boundingBox())!.y;

    held.release();

    // After data arrives: problem icon appears with count 2 (lte down + 2 nodes with no data).
    const icon = panel.getByTestId('dmap-problem-icon');
    await expect(icon).toBeVisible();
    await expect(icon).toHaveAttribute('aria-label', '2 problems');
    await expect(icon).toHaveAttribute('data-dmap-severity', 'error');
    await expect(icon).toContainText('2');
    await expect(panel.getByTestId('dmap-status-band')).toHaveCount(0);

    // The floating icon never moves the diagram top.
    const stageTopAfter = (await stage.boundingBox())!.y;
    const svgTopAfter = (await svg.boundingBox())!.y;
    expect(Math.abs(stageTopAfter - stageTopBefore)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(svgTopAfter - svgTopBefore)).toBeLessThanOrEqual(0.5);

    // Click pins the problem list; the setup problem (pg-node~gone) is absent in view mode.
    await icon.click();
    const list = page.getByTestId('dmap-problem-list');
    await expect(list).toBeVisible();
    await expect(list.getByTestId('dmap-problem-item')).toHaveCount(2);
    await expect(list).not.toContainText('pg-node~gone');
    await expect(list).toContainText('1 cell is down');
    await expect(list).toContainText('2 cells have no data');

    // Opening one item reveals its details.
    const noDataRow = list.getByRole('button', { name: /2 cells have no data/ });
    await noDataRow.click();
    await expect(list.getByTestId('dmap-problem-details')).toContainText('returned no data');
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);

    // Dragging the legend onto the problem icon leaves the icon on top.
    const legend = panel.getByTestId('dmap-legend');
    const handle = legend.getByRole('button', { name: 'Legend' });
    const hBox = (await handle.boundingBox())!;
    const iBox = (await icon.boundingBox())!;
    await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(iBox.x + iBox.width / 2, iBox.y + iBox.height / 2, { steps: 8 });
    await page.mouse.up();
    const topHit = await icon.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !!hit && el.contains(hit);
    });
    expect(topHit).toBe(true);

    // In panel edit, the setup problem (pg-node~gone) joins the list.
    await page.unroute('**/api/ds/query*');
    await gotoPanelEditPage({ dashboard: { uid }, id: panelId });
    const editPanel = page.getByTestId('dmap-panel').first();
    const editIcon = editPanel.getByTestId('dmap-problem-icon');
    await expect(editIcon).toBeVisible();
    await editIcon.click();
    const editList = page.getByTestId('dmap-problem-list');
    await expect(editList).toBeVisible();
    await expect(editList).toContainText('pg-node~gone');
    expect(await editList.getByTestId('dmap-problem-item').count()).toBeGreaterThanOrEqual(3);
  } finally {
    held.release();
    await request.delete(`/api/dashboards/uid/${uid}`);
  }
});

test('Show problems off hides data problems in view mode while panel edit still shows setup problems', async ({
  gotoDashboardPage,
  gotoPanelEditPage,
  page,
  request,
}, testInfo) => {
  const uid = `picon-opt-${testInfo.workerIndex}-${Date.now()}`;
  const panelId = await createProblemDashboard(request, uid, { problems: { show: false } });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoDashboardPage({ uid });
    const panel = page.getByTestId('dmap-panel').first();
    await expect(panel).toHaveAttribute('data-dmap-patched', /[1-9]/);
    await expect(panel.getByTestId('dmap-problem-icon')).toHaveCount(0);

    await gotoPanelEditPage({ dashboard: { uid }, id: panelId });
    const editPanel = page.getByTestId('dmap-panel').first();
    const editIcon = editPanel.getByTestId('dmap-problem-icon');
    await expect(editIcon).toBeVisible();
    await editIcon.click();
    const editList = page.getByTestId('dmap-problem-list');
    await expect(editList).toContainText('pg-node~gone');
    await expect(editList).not.toContainText('1 cell is down');
    await expect(editList).not.toContainText('2 cells have no data');
  } finally {
    await request.delete(`/api/dashboards/uid/${uid}`);
  }
});

for (const theme of ['light', 'dark'] as const) {
  test(`problem icon and open list look right in the ${theme} theme`, async ({
    gotoDashboardPage,
    page,
    request,
  }, testInfo) => {
    const uid = `picon-${theme}-${testInfo.workerIndex}-${Date.now()}`;
    await createProblemDashboard(request, uid);
    try {
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      await page.setViewportSize({ width: 1280, height: 800 });
      await gotoDashboardPage({ uid, queryParams: new URLSearchParams({ theme }) });
      const panel = page.getByTestId('dmap-panel').first();
      await expect(panel).toHaveCSS('color-scheme', theme);
      const icon = panel.getByTestId('dmap-problem-icon');
      await expect(icon).toHaveAttribute('aria-label', '2 problems');

      const iconPath = path.join(SHOT_DIR, `icon-${theme}.png`);
      await panel.screenshot({ path: iconPath });
      await testInfo.attach(`problem-icon-${theme}`, { path: iconPath, contentType: 'image/png' });

      await icon.click();
      const list = page.getByTestId('dmap-problem-list');
      await expect(list).toBeVisible();
      await list.getByRole('button', { name: /2 cells have no data/ }).click();
      await expect(list.getByTestId('dmap-problem-details')).toBeVisible();
      // Move pointer away so the list is captured un-faded for readability.
      await page.mouse.move(1, 1);
      await expect(list).not.toHaveClass(/dmap-problem-list-faded/);

      const listPath = path.join(SHOT_DIR, `list-${theme}.png`);
      await panel.screenshot({ path: listPath });
      await testInfo.attach(`problem-list-${theme}`, { path: listPath, contentType: 'image/png' });
    } finally {
      await request.delete(`/api/dashboards/uid/${uid}`);
    }
  });
}
