import { type APIRequestContext, type Page } from '@playwright/test';
import { expect, test } from './authoring-fixtures';

/**
 * The items in the corners of a panel taller than the view (the legend, the last data timestamp, the corner row, and
 * the diagram stage) do not jump when the first data comes. With **Draw before data** the diagram and the legend show
 * before the first result, and the first result brings the floating problem icon. The page records the place of each
 * item in each frame, on a slow CPU, from the first frame on.
 */

const ITEMS = ['dmap-legend', 'dmap-last-data', 'dmap-corner', 'dmap-stage'] as const;

/** Records the top of each item in each frame where it changed, from the first frame of the page. */
async function recordFrames(page: Page) {
  await page.addInitScript((items: readonly string[]) => {
    const log: Record<string, number[]> = {};
    const icons: number[] = [];
    (window as unknown as { __frames: unknown }).__frames = { log, icons };
    const tick = () => {
      const panel = document.querySelector('[data-testid="dmap-panel"]');
      if (panel) {
        for (const id of items) {
          const el = panel.querySelector(`[data-testid="${id}"]`);
          if (el) {
            const y = Math.round(el.getBoundingClientRect().y);
            const list = (log[id] ??= []);
            if (list[list.length - 1] !== y) {
              list.push(y);
            }
          }
        }
        const iconHeight = Math.round(
          panel.querySelector('[data-testid="dmap-problem-icon"]')?.getBoundingClientRect().height ?? 0
        );
        if (icons[icons.length - 1] !== iconHeight) {
          icons.push(iconHeight);
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, ITEMS);
}

async function demoCopy(request: APIRequestContext, uid: string, options: Record<string, unknown>) {
  const demo = await (await request.get('/api/dashboards/uid/drawiomap-demo')).json();
  const panel = demo.dashboard.panels.find((p: { id: number }) => p.id === 1);
  const dashboard = {
    ...demo.dashboard,
    id: null,
    uid,
    title: uid,
    refresh: '',
    panels: [{ ...panel, options: { ...panel.options, ...options } }],
  };
  const response = await request.post('/api/dashboards/db', { data: { dashboard, overwrite: true } });
  expect(response.ok(), await response.text()).toBe(true);
  return uid;
}

for (const corner of ['bottom-right', 'top-left'] as const) {
  test(`the diagram and corner items stay steady when the first data brings the problem icon (legend ${corner})`, async ({
    page,
    request,
    gotoDashboardPage,
  }, testInfo) => {
    const uid = await demoCopy(request, `steady-${corner}-${testInfo.workerIndex}-${Date.now()}`, {
      zoom: { mode: 'custom', percent: 250, wheel: true, pan: true },
      legend: { show: true, corner },
    });
    try {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await recordFrames(page);
      await gotoDashboardPage({ uid });
      const panel = page.getByTestId('dmap-panel');
      // the first data brings the problem icon and the timestamp
      await expect(panel.getByTestId('dmap-problem-icon')).toBeVisible();
      await expect(panel.getByTestId('dmap-last-data')).toBeVisible();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const { log, icons } = await page.evaluate(
        () => (window as unknown as { __frames: { log: Record<string, number[]>; icons: number[] } }).__frames
      );
      // the problem icon came after the first frame of the panel: the run shows the change
      expect(icons[0]).toBe(0);
      expect(icons.at(-1)).toBeGreaterThan(0);
      const steady = [
        'dmap-stage',
        'dmap-corner',
        'dmap-last-data',
        ...(corner === 'bottom-right' ? ['dmap-legend'] : []),
      ];
      for (const id of steady) {
        // the diagram, corner row, timestamp and bottom-right legend never move
        expect(log[id], `${id}: ${log[id]}`).toHaveLength(1);
      }
      if (corner === 'top-left') {
        // top-left legend clears the corner row when the icon appears, at most one move and never back
        expect(new Set(log['dmap-legend']).size, `dmap-legend: ${log['dmap-legend']}`).toBe(log['dmap-legend'].length);
        expect(log['dmap-legend'].length, `dmap-legend: ${log['dmap-legend']}`).toBeLessThanOrEqual(2);
      }
    } finally {
      await request.delete(`/api/dashboards/uid/${uid}`);
    }
  });
}
