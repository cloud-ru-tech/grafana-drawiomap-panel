import { type Locator, type Page } from '@playwright/test';
import type { ConfigV4 } from '../src/model/v4';
import { expect, test } from './authoring-fixtures';

/**
 * A row of the pinned warning list and a row of the status band light their cells on the map (the other cells dim),
 * on a pointer hover and on the keyboard focus. A warning about the whole panel lights nothing.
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

/** Moves the pointer to the top-left corner of the page, away from the panel. */
const away = (page: Page) => page.mouse.move(1, 1);

test('a warning row and a band row light their cells on hover and focus', async ({
  gotoDashboardPage,
  page,
  request,
}, testInfo) => {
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
  const uid = `whl-${testInfo.workerIndex}-${Date.now()}`;
  const dashboard = {
    ...demo.dashboard,
    id: null,
    uid,
    title: uid,
    refresh: '',
    panels: [
      {
        ...panel,
        gridPos: { x: 0, y: 0, w: 24, h: 20 },
        options: { ...panel.options, config },
        // a failed query: the datasource rejects the query text of `speed` (the capacity of the LAN links)
        targets: panel.targets.map((t: { refId: string }) => (t.refId === 'speed' ? { ...t, expr: 'rate(up[5m]' } : t)),
      },
    ],
  };
  const response = await request.post('/api/dashboards/db', { data: { dashboard, overwrite: true } });
  expect(response.ok(), await response.text()).toBe(true);
  try {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await gotoDashboardPage({ uid });
    const view = page.getByTestId('dmap-panel').first();
    const badge = view.getByTestId('dmap-warning-badge');
    await expect(badge).toBeVisible();
    await badge.click();
    const list = page.getByRole('dialog', { name: /warnings?$/ });
    await expect(list).toBeVisible();
    const rows = list.getByTestId('dmap-warning-item');
    const row = (text: string | RegExp) => rows.filter({ hasText: text });

    // a cell warning lights the router cells
    const missing = row('no attribute `absent`');
    await expect(missing).toHaveAttribute('data-dmap-cells', /\d+/);
    await missing.hover();
    await expectLit(view, 'pg-node~rtr-');
    expect((await hitIds(view)).filter((id) => id.startsWith('pg-node~')).every((id) => id.includes('rtr-'))).toBe(
      true
    );
    await away(page);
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
    await away(page);
    await expectClear(view);

    // a panel-level warning lights nothing and takes no focus of its own
    const panelRow = row(/gone/);
    await expect(panelRow).not.toHaveAttribute('data-dmap-cells', /.*/);
    await panelRow.hover();
    await expectClear(view);

    // the keyboard focus lights too; the blur clears
    await missing.focus();
    await expectLit(view, 'pg-node~rtr-');
    await missing.blur();
    await expectClear(view);

    // Esc closes the list under the pointer: React sends no leave, the unmount clears
    await missing.hover();
    await expectLit(view, 'pg-node~rtr-');
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expectClear(view);

    // a band row lights its cells
    const band = view.getByTestId('dmap-status-band').locator('.dmap-status-summary', { hasText: 'No data' });
    await expect(band).toBeVisible();
    await expect(band).toHaveAttribute('tabindex', '0');
    await band.hover();
    await expectLit(view, 'pg-node~net-');
    await away(page);
    await expectClear(view);
    await band.focus();
    await expectLit(view, 'pg-node~net-');
    await band.blur();
    await expectClear(view);
  } finally {
    await request.delete(`/api/dashboards/uid/${uid}`);
  }
});
