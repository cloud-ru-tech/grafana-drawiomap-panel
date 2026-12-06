import { expect, test } from './authoring-fixtures';

/**
 * The problem icon: the hover tooltip shows one short line for each problem, and a click pins the list, where a line
 * opens its details. A failed query that no cell uses is a setup problem: hidden in view mode, shown in panel edit.
 */
test('a click on the problem icon pins the list; an unused failed query shows in panel edit with its details', async ({
  gotoDashboardPage,
  gotoPanelEditPage,
  page,
  request,
}, testInfo) => {
  const demo = await (await request.get('/api/dashboards/uid/drawiomap-demo')).json();
  const panel = demo.dashboard.panels.find((p: { id: number }) => p.id === 1);
  const uid = `wlist-${testInfo.workerIndex}-${Date.now()}`;
  const dashboard = {
    ...demo.dashboard,
    id: null,
    uid,
    title: uid,
    refresh: '',
    panels: [
      {
        ...panel,
        gridPos: { x: 0, y: 0, w: 24, h: 18 },
        // a query that no class uses, with a query text that the datasource rejects
        targets: [...panel.targets, { ...panel.targets[0], refId: 'broken', expr: 'rate(up[5m]' }],
      },
    ],
  };
  const response = await request.post('/api/dashboards/db', { data: { dashboard, overwrite: true } });
  expect(response.ok(), await response.text()).toBe(true);
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    // In view mode, the unused failed query is a setup problem and stays hidden.
    await gotoDashboardPage({ uid });
    const viewIcon = page.getByTestId('dmap-problem-icon');
    await expect(viewIcon).toBeVisible();
    await viewIcon.hover();
    await expect(page.getByTestId('dmap-problem-tooltip')).not.toContainText('broken');

    // In panel edit, the unused failed query shows in the tooltip and pinned list.
    await gotoPanelEditPage({ dashboard: { uid }, id: String(panel.id) });
    const icon = page.getByTestId('dmap-problem-icon');
    await expect(icon).toBeVisible();
    await icon.hover();
    const tip = page.getByTestId('dmap-problem-tooltip');
    await expect(tip).toContainText(/Query broken .* fails and no cell uses it/);
    // the short line only: no query text in the tooltip
    await expect(tip).not.toContainText('rate(up[5m]');

    await icon.click();
    await expect(tip).toHaveCount(0);
    const list = page.getByTestId('dmap-problem-list');
    await expect(list).toBeVisible();
    const toggle = list.getByRole('button', { name: /Query broken .* fails and no cell uses it/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    const details = toggle.locator('..').getByTestId('dmap-problem-details');
    await expect(details).toContainText('rate(up[5m]');
    await expect(details).toContainText('Error:');
    // a click inside the list does not close it; Esc does
    await expect(list).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(icon).toBeFocused();
  } finally {
    await request.delete(`/api/dashboards/uid/${uid}`);
  }
});
