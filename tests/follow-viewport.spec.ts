import type { APIRequestContext, Locator } from '@playwright/test';
import type { BindingConfig } from '../src/config/v4';
import { expect, test } from './authoring-fixtures';

/**
 * The legend, the last data timestamp and the problem icon stay in the part of the panel that the page shows. The
 * scroll container and the bars over it differ between Grafana versions (an inner scroll element below sticky
 * controls in 13, the page below a fixed header in 12), so this spec runs in the matrix: @matrix.
 */

/** The item shows: a hit test at its middle finds the item, not a bar of Grafana or nothing. */
async function shown(item: Locator) {
  await expect
    .poll(() =>
      item.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return r.height > 0 && r.bottom <= innerHeight && !!hit && el.contains(hit);
      })
    )
    .toBe(true);
}

test.use({ viewport: { width: 1280, height: 560 } });

test('@matrix the legend and the timestamp stay in view when the bottom of the panel is below the view', async ({
  gotoDashboardPage,
}) => {
  const dashboardPage = await gotoDashboardPage({ uid: 'drawiomap-demo' });
  const panel = (await dashboardPage.getPanelByTitle('demo-lab L3')).locator;
  const wrapper = panel.getByTestId('dmap-panel');
  await expect(wrapper).toHaveAttribute('data-dmap-patched', /[1-9]/);
  // the panel is taller than the view: its bottom edge is out of view
  expect(await wrapper.evaluate((el) => el.getBoundingClientRect().bottom > innerHeight)).toBe(true);
  await shown(panel.getByTestId('dmap-legend'));
  await shown(panel.getByTestId('dmap-last-data'));
});

/**
 * A copy of the demo dashboard with one tall map panel that has a data problem (two nodes with no data). `legend`
 * replaces the legend options of the panel.
 */
async function tallProblemDashboard(request: APIRequestContext, uid: string, legend?: Record<string, unknown>) {
  const demo = await (await request.get('/api/dashboards/uid/drawiomap-demo')).json();
  const panel = demo.dashboard.panels.find((p: { id: number }) => p.id === 1);
  const config: BindingConfig = panel.options.config;
  const noData = { match: { key: 'job="${key}-no-data"' } };
  const dashboard = {
    ...demo.dashboard,
    id: null,
    uid,
    title: uid,
    refresh: '',
    panels: [
      {
        ...panel,
        title: 'tall',
        gridPos: { x: 0, y: 0, w: 24, h: 26 },
        options: {
          ...panel.options,
          ...(legend ? { legend } : {}),
          config: { ...config, overrides: { ...config.overrides, 'pg-node~net-a': noData } },
        },
      },
    ],
  };
  const response = await request.post('/api/dashboards/db', { data: { dashboard, overwrite: true } });
  expect(response.ok(), await response.text()).toBe(true);
}

test('@matrix the problem icon stays in view when the top of the panel is scrolled out of view', async ({
  gotoDashboardPage,
  page,
  request,
}, testInfo) => {
  const uid = `follow-${testInfo.workerIndex}-${Date.now()}`;
  await tallProblemDashboard(request, uid);
  try {
    await gotoDashboardPage({ uid });
    const wrapper = page.getByTestId('dmap-panel');
    const icon = wrapper.getByTestId('dmap-problem-icon');
    await expect(icon).toBeVisible();
    const top = () => wrapper.evaluate((el) => el.getBoundingClientRect().top);
    const start = await top();
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 300);
    // the top of the panel and its problem icon place are now above the visible area (below the Grafana bars)
    await expect.poll(top).toBeLessThan(start - 250);
    await shown(icon);
  } finally {
    await request.delete(`/api/dashboards/uid/${uid}`);
  }
});

test('@matrix an open top-right legend does not cover the timestamp in a narrow visible part of the panel', async ({
  gotoDashboardPage,
  page,
  request,
}, testInfo) => {
  const uid = `follow-strip-${testInfo.workerIndex}-${Date.now()}`;
  await tallProblemDashboard(request, uid, { show: true, corner: 'top-right', collapsed: true });
  try {
    // a low window: below the Grafana bars 150 to 200 px of the panel show, less than the open legend needs
    await page.setViewportSize({ width: 1280, height: 290 });
    await gotoDashboardPage({ uid });
    const wrapper = page.getByTestId('dmap-panel');
    await expect(wrapper).toHaveAttribute('data-dmap-patched', /[1-9]/);
    const legend = wrapper.getByTestId('dmap-legend');
    const stamp = wrapper.getByTestId('dmap-last-data');
    const top = () => wrapper.evaluate((el) => el.getBoundingClientRect().top);
    const start = await top();
    await page.mouse.move(640, 200);
    await page.mouse.wheel(0, 300);
    // the top and the bottom of the panel are out of view: the legend and the timestamp are in the same narrow part
    await expect.poll(top).toBeLessThan(start - 250);
    expect(await wrapper.evaluate((el) => el.getBoundingClientRect().bottom > innerHeight)).toBe(true);
    /** The px between the bottom of the legend and the top of the timestamp. */
    const gap = () =>
      wrapper.evaluate((el) => {
        const box = (id: string) => el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
        return box('dmap-last-data').top - box('dmap-legend').bottom;
      });
    const handle = legend.getByRole('button', { name: 'Legend' });
    // open, close and open again while the page is scrolled
    for (const open of [true, false, true]) {
      await handle.click();
      await expect(handle).toHaveAttribute('aria-expanded', String(open));
      await expect.poll(gap).toBeGreaterThanOrEqual(4);
      await shown(stamp);
      await shown(handle);
    }
    // the open legend is cut to the visible part: its entries scroll in it
    expect(await legend.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    // more scroll: the two stay apart
    await page.mouse.move(640, 200);
    await page.mouse.wheel(0, 60);
    await expect.poll(top).toBeLessThan(start - 300);
    await expect.poll(gap).toBeGreaterThanOrEqual(4);
    await shown(stamp);
  } finally {
    await request.delete(`/api/dashboards/uid/${uid}`);
  }
});
