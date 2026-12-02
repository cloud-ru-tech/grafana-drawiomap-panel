import { type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type { ConfigV4 } from '../src/model/v4';
import { expect, test } from './authoring-fixtures';

/**
 * A row of the pinned warning list and a row of the status band light their cells on the map (the other cells dim),
 * on a pointer hover and on the keyboard focus. A warning about the whole panel lights nothing. While a row with cells
 * is lit, the pinned list fades so that the cells under it show.
 */

const hitIds = (panel: Locator) =>
  panel
    .locator('g.dmap-legend-hit[data-cell-id]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-cell-id')!).filter((id) => !id.includes('#')));

async function expectLit(panel: Locator, prefix: string) {
  await expect(panel.locator('svg.dmap-legend-active')).toHaveCount(1);
  await expect(panel.locator(`g.dmap-legend-hit[data-cell-id^="${prefix}"]`).first()).toBeAttached();
  // the other cells dim
  await expect(panel.locator('g.dmap-legend-member:not(.dmap-legend-hit)').first()).toBeAttached();
}

async function expectClear(panel: Locator) {
  await expect(panel.locator('svg.dmap-legend-active')).toHaveCount(0);
  await expect(panel.locator('.dmap-legend-hit')).toHaveCount(0);
}

/** The alpha of the computed background colour of the pinned list. */
const listAlpha = (page: Page) =>
  page.getByTestId('dmap-warning-list').evaluate((el) => {
    const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/);
    const parts = m ? m[1].split(',') : [];
    return parts.length === 4 ? Number(parts[3]) : 1;
  });

/** Moves the pointer to the top-left corner of the page, away from the panel. */
const away = (page: Page) => page.mouse.move(1, 1);

/**
 * A copy of the demo dashboard with a cell warning (missing attribute), an unknown query, a failed query, a
 * panel-level warning, and two nodes with no data (a band row). The band shows one cause and the "+N more" row.
 * Returns the uid.
 */
async function highlightDashboard(request: APIRequestContext, uid: string, refresh = '') {
  const demo = await (await request.get('/api/dashboards/uid/drawiomap-demo')).json();
  const panel = demo.dashboard.panels.find((p: { id: number }) => p.id === 1);
  const demoConfig: ConfigV4 = panel.options.config;
  const noData = { match: { key: 'job="${key}-no-data"' } };
  const config: ConfigV4 = {
    ...demoConfig,
    classes: {
      ...demoConfig.classes,
      // a cell warning: the router cells have no attribute `absent`
      'router-cpu': { ...demoConfig.classes['router-cpu'], match: { key: 'job', absent: 'job' } },
      // an unknown query on the tunnel links
      tunnels: { ...demoConfig.classes.tunnels, up: 'nope' },
    },
    overrides: {
      ...demoConfig.overrides,
      // two nodes that select no series: a band row
      'pg-node~net-a': noData,
      'pg-node~net-b': noData,
      // a panel-level warning: an override of a cell that the diagram does not have
      'pg-node~gone': {},
    },
  };
  const dashboard = {
    ...demo.dashboard,
    id: null,
    uid,
    title: uid,
    refresh,
    panels: [
      {
        ...panel,
        gridPos: { x: 0, y: 0, w: 24, h: 20 },
        options: { ...panel.options, config, summary: { ...panel.options.summary, maxRows: 2 } },
        // a failed query: the datasource rejects the query text of `speed` (the capacity of the LAN links)
        targets: panel.targets.map((t: { refId: string }) => (t.refId === 'speed' ? { ...t, expr: 'rate(up[5m]' } : t)),
      },
    ],
  };
  const response = await request.post('/api/dashboards/db', { data: { dashboard, overwrite: true } });
  expect(response.ok(), await response.text()).toBe(true);
  return uid;
}

test('a warning row and a band row light their cells on hover and focus; the list fades', async ({
  gotoDashboardPage,
  page,
  request,
}, testInfo) => {
  const uid = await highlightDashboard(request, `whl-${testInfo.workerIndex}-${Date.now()}`);
  try {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await gotoDashboardPage({ uid });
    const view = page.getByTestId('dmap-panel').first();
    const badge = view.getByTestId('dmap-warning-badge');
    await expect(badge).toBeVisible();
    await badge.click();
    const list = page.getByRole('dialog', { name: /warnings?$/ });
    await expect(list).toBeVisible();
    const box = page.getByTestId('dmap-warning-list');
    expect(await listAlpha(page)).toBe(1);
    const rows = list.getByTestId('dmap-warning-item');
    const row = (text: string | RegExp) => rows.filter({ hasText: text });

    // a cell warning lights the router cells, and the list fades
    const missing = row('no attribute `absent`');
    await expect(missing).toHaveAttribute('data-dmap-cells', /\d+/);
    await missing.hover();
    await expectLit(view, 'pg-node~rtr-');
    expect((await hitIds(view)).filter((id) => id.startsWith('pg-node~')).every((id) => id.includes('rtr-'))).toBe(
      true
    );
    await expect(box).toHaveClass(/dmap-warning-list-faded/);
    await expect.poll(() => listAlpha(page)).toBeLessThan(0.5);
    expect(await box.evaluate((el) => getComputedStyle(el).textShadow)).not.toBe('none');
    // the leave of the row restores the list at once
    await away(page);
    await expect(box).not.toHaveClass(/dmap-warning-list-faded/);
    expect(await listAlpha(page)).toBe(1);
    await expectClear(view);

    // a failed query lights the cells that bind it
    const failed = row(/rejects the query/);
    await expect(failed).toHaveAttribute('data-dmap-cells', /\d+/);
    await failed.hover();
    await expectLit(view, 'pg-link~');
    await away(page);
    await expectClear(view);

    // an unknown query lights the cells that bind it
    const unknown = row(/nope/);
    await expect(unknown).toHaveAttribute('data-dmap-cells', /\d+/);
    await unknown.hover();
    await expectLit(view, 'pg-link~');
    // the pointer goes from the row to the next one, a panel-level warning: the light goes, the list does not fade
    const panelRow = row(/gone/);
    await expect(panelRow).not.toHaveAttribute('data-dmap-cells', /.*/);
    await panelRow.hover();
    await expectClear(view);
    await expect(box).not.toHaveClass(/dmap-warning-list-faded/);

    // the keyboard focus lights too; the blur clears
    await missing.focus();
    await expectLit(view, 'pg-node~rtr-');
    await expect(box).toHaveClass(/dmap-warning-list-faded/);
    await missing.blur();
    await expectClear(view);

    // Esc closes the list under the pointer: React sends no leave, the unmount clears
    await missing.hover();
    await expectLit(view, 'pg-node~rtr-');
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expectClear(view);

    // the band shows one cause and the toggle; all causes show after a click on the toggle
    const toggle = view.getByTestId('dmap-status-band').getByRole('button');
    await toggle.click();
    await expect(toggle).toHaveText('Show less');
    const noData = view.getByTestId('dmap-status-band').locator('.dmap-status-summary', { hasText: 'No data' });
    await expect(noData).toBeVisible();
    await expect(noData).toHaveAttribute('tabindex', '0');
    await noData.hover();
    await expectLit(view, 'pg-node~net-');
    // from the cause onto the toggle: the light goes
    await toggle.hover();
    await expectClear(view);
    await noData.hover();
    await expectLit(view, 'pg-node~net-');
    await away(page);
    await expectClear(view);
    await noData.focus();
    await expectLit(view, 'pg-node~net-');
    await noData.blur();
    await expectClear(view);
  } finally {
    await request.delete(`/api/dashboards/uid/${uid}`);
  }
});

test('a lit row stays lit with its cells through a refresh', async ({ gotoDashboardPage, page, request }, testInfo) => {
  // the dashboard refreshes each 5 s
  const uid = await highlightDashboard(request, `whr-${testInfo.workerIndex}-${Date.now()}`, '5s');
  try {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await gotoDashboardPage({ uid });
    const view = page.getByTestId('dmap-panel').first();
    await view.getByTestId('dmap-warning-badge').click();
    const missing = page.getByTestId('dmap-warning-item').filter({ hasText: 'no attribute `absent`' });
    await missing.hover();
    await expectLit(view, 'pg-node~rtr-');
    const before = (await hitIds(view)).sort();
    const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/api/ds/query'));
    await (await refreshed).finished();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await expectLit(view, 'pg-node~rtr-');
    expect((await hitIds(view)).sort()).toEqual(before);
    await expect(page.getByTestId('dmap-warning-list')).toHaveClass(/dmap-warning-list-faded/);
    await away(page);
    await expectClear(view);
  } finally {
    await request.delete(`/api/dashboards/uid/${uid}`);
  }
});
