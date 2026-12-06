import type { ConfigV4 } from '../src/model/v4';
import { expect, test, promTarget } from './authoring-fixtures';

// One empty health query matches 26 fictional devices.
const COUNT = 26;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="660" height="330" viewBox="0 0 660 330">
  <g data-cell-id="0" data-meta-pg-schema="1">${Array.from(
    { length: COUNT },
    (_, i) =>
      `<g data-cell-id="device-${i}" data-meta-pg-id="device-${i}" data-meta-bind="health" data-meta-key="device-${i}" data-meta-pg-kind="node" data-meta-pg-schema="1" transform="translate(${(i % 7) * 95} ${Math.floor(i / 7) * 80})"><rect width="80" height="50" fill="#d5e8d4" stroke="#82b366"/><text x="8" y="30">Device ${i}</text></g>`
  ).join('')}</g>
</svg>`;

const emptyConfig: ConfigV4 = {
  version: 4,
  freshness: '3x',
  classes: { health: { match: { key: 'device' }, status: 'health' } },
  overrides: {},
};

test('stale cells get one stale problem row and the Stale legend entry, never their last fresh text', async ({
  page,
  createDiagram,
  gotoDashboardPage,
}, testInfo) => {
  // Each device has a value, and a freshness of 1 ms makes each sample stale at once (spec 3.5, A10).
  const config: ConfigV4 = {
    ...emptyConfig,
    classes: { health: { match: { key: 'device' }, status: 'health', freshness: '1ms' } },
  };
  const expr = Array.from(
    { length: COUNT },
    (_, i) => `label_replace(vector(1), "device", "device-${i}", "", "")`
  ).join(' or ');
  const uid = await createDiagram(config, { svg, targets: [promTarget('health', expr)] });
  await gotoDashboardPage({ uid });
  const panel = page.getByTestId('dmap-panel');
  await expect(panel.locator('[data-cell-id^="device-"][data-dmap-status="stale"]')).toHaveCount(COUNT);
  await expect(panel.getByTestId('dmap-status-band')).toHaveCount(0);
  const icon = panel.getByTestId('dmap-problem-icon');
  await expect(icon).toBeVisible();
  await expect(icon).toHaveAttribute('data-dmap-severity', 'stale');
  await expect(icon).toHaveAttribute('aria-label', '1 problem');
  await icon.click();
  const rows = page.getByTestId('dmap-problem-item');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(`${COUNT} cells show old data: query health`);
  await expect(rows).toHaveAttribute('data-dmap-severity', 'stale');
  await page.keyboard.press('Escape');
  const legend = panel.getByTestId('dmap-legend');
  const handle = legend.getByRole('button', { name: 'Legend' });
  await handle.click();
  await expect(handle).toHaveAttribute('aria-expanded', 'true');
  const state = legend.getByRole('group', { name: 'State', exact: true });
  await expect(state.getByTestId('dmap-legend-entry')).toHaveText(['◷Stale']);
  await expect(state.locator('[data-dmap-marker]')).toHaveCount(1);
  // no value block counts a stale cell
  await expect(legend.getByRole('group')).toHaveCount(1);
  const screenshot = testInfo.outputPath('problem-stale.png');
  await panel.screenshot({ path: screenshot });
  await testInfo.attach('problem-stale', { path: screenshot, contentType: 'image/png' });
});

for (const viewport of [{ name: 'narrow', width: 400, height: 800 }]) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
    test('all queries empty: one problem row for 26 cells; the diagram keeps the full panel height', async ({
      page,
      createDiagram,
      gotoDashboardPage,
    }, testInfo) => {
      const uid = await createDiagram(emptyConfig, { svg, targets: [promTarget('health', 'absent(vector(1))')] });
      await gotoDashboardPage({ uid });
      const panel = page.getByTestId('dmap-panel');
      await expect(panel.locator('[data-cell-id^="device-"][data-dmap-status="missing"]')).toHaveCount(COUNT);
      await expect(panel.getByTestId('dmap-status-band')).toHaveCount(0);
      const icon = panel.getByTestId('dmap-problem-icon');
      await expect(icon).toBeVisible();
      await expect(icon).toHaveAttribute('aria-label', '1 problem');
      await icon.click();
      const rows = page.getByTestId('dmap-problem-item');
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText(`${COUNT} cells have no data: query health`);
      const panelBox = (await panel.boundingBox())!;
      const stage = (await panel.getByTestId('dmap-stage').boundingBox())!;
      // No status band takes height above the stage.
      expect(Math.abs(stage.y - panelBox.y)).toBeLessThanOrEqual(1);
      const screenshot = testInfo.outputPath(`problem-${viewport.name}.png`);
      await panel.screenshot({ path: screenshot });
      await testInfo.attach(`problem-${viewport.name}`, { path: screenshot, contentType: 'image/png' });
    });
  });
}
