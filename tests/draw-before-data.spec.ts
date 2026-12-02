import type { Locator, Page } from '@playwright/test';
import { expect, test } from './authoring-fixtures';

const rgbOf = (color: string): [number, number, number] => {
  const parts = (color.match(/\d+/g) ?? []).slice(0, 3).map(Number);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
};

const isGrey = (color: string): boolean => {
  const [r, g, b] = rgbOf(color);
  return Math.max(r, g, b) - Math.min(r, g, b) <= 30;
};

const isGreen = (color: string): boolean => {
  const [r, g, b] = rgbOf(color);
  return g > r + 40 && g > b + 40;
};

const computedStroke = (shape: Locator) => shape.evaluate((el) => getComputedStyle(el).stroke);

/** Hold every /api/ds/query request until release() runs so pre-data assertions cannot race the backend. */
async function holdQueries(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { held: 0, responses: 0, release };
  page.on('response', (response) => {
    if (new URL(response.url()).pathname.endsWith('/api/ds/query')) {
      state.responses++;
    }
  });
  await page.route('**/api/ds/query*', async (route) => {
    state.held++;
    await gate;
    await route.continue().catch(() => {});
  });
  return state;
}

test('draws the diagram with grey loading cells before a slow query returns, and hides it when the option is off', async ({
  page,
  gotoDashboardPage,
  readProvisionedDashboard,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const dashboard = await readProvisionedDashboard({ fileName: 'draw-before-data.json' });
  const held = await holdQueries(page);

  try {
    const dashboardPage = await gotoDashboardPage({ uid: dashboard.uid });
    const onPanel = dashboardPage.getPanelByTitle('Draw before data on');
    const offPanel = dashboardPage.getPanelByTitle('Draw before data off');

    // Both panels start their slow query (proves the patch does not suppress initial queries).
    await expect.poll(() => held.held).toBeGreaterThanOrEqual(2);
    expect(held.responses).toBe(0);

    // Option on (default): the diagram renders before the query returns, with grey loading cells.
    await expect(onPanel.locator.getByTestId('dmap-panel')).toBeVisible();
    await expect(onPanel.locator.getByTestId('dmap-stage').locator('svg').first()).toBeVisible();
    const onCell = onPanel.locator.locator('[data-cell-id="rtr-a"]');
    await expect(onCell).toHaveAttribute('data-dmap-status', 'missing');
    await expect(onCell).toHaveAttribute('data-dmap-reason', 'Loading data');
    expect(isGrey(await computedStroke(onCell.locator('rect')))).toBe(true);
    // The first load is not a warning, and the status band does not show for it: the diagram does not move when the
    // data comes.
    await expect(onPanel.locator.getByTestId('dmap-panel')).toHaveAttribute('data-dmap-warnings', '0');
    await expect(onPanel.locator.getByTestId('dmap-warning-badge')).toHaveCount(0);
    await expect(onPanel.locator.getByTestId('dmap-status-band')).toHaveCount(0);

    // Hover card shows "Loading data" before the first result.
    await onCell.hover();
    await expect(page.getByRole('tooltip', { name: 'rtr-a' })).toContainText('Loading data');
    await page.mouse.move(1, 1);

    // Option off: nothing of the panel is drawn before the first query result.
    await expect(offPanel.locator.getByTestId('dmap-panel')).toHaveCount(0);
    expect(held.responses).toBe(0);

    held.release();

    // After the slow query returns, both panels show the green data colour.
    await expect(onCell).toHaveAttribute('data-dmap-status', 'normal');
    await expect.poll(async () => isGreen(await computedStroke(onCell.locator('rect')))).toBe(true);

    await expect(offPanel.locator.getByTestId('dmap-panel')).toBeVisible();
    const offCell = offPanel.locator.locator('[data-cell-id="rtr-a"]');
    await expect(offCell).toHaveAttribute('data-dmap-status', 'normal');
    await expect.poll(async () => isGreen(await computedStroke(offCell.locator('rect')))).toBe(true);
  } finally {
    held.release();
  }
});

test('Draw before data switch in the View options reflects the default and saved value', async ({
  gotoPanelEditPage,
  readProvisionedDashboard,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'draw-before-data.json' });

  const onEdit = await gotoPanelEditPage({ dashboard: { uid: dashboard.uid }, id: '1' });
  const onView = onEdit.getCustomOptions('View');
  await onView.expand();
  await expect(onView.getSwitch('Draw before data')).toBeChecked();

  const offEdit = await gotoPanelEditPage({ dashboard: { uid: dashboard.uid }, id: '2' });
  const offView = offEdit.getCustomOptions('View');
  await offView.expand();
  await expect(offView.getSwitch('Draw before data')).not.toBeChecked();
});
