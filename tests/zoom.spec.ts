import { devices, type Locator, type Page } from '@playwright/test';
import { type DashboardPage } from '@grafana/plugin-e2e';
import { regionProbe } from './authoring-controls';
import { expect, test } from './authoring-fixtures';
// The screenshots show the timestamp in the browser time zone: a fixed zone keeps the zone of the test machine out.
test.use({ timezoneId: 'Europe/Berlin' });

const SHOTS = process.env.DMAP_SCREENSHOTS; // a directory: write the screenshots there

const viewBox = (panel: Locator) => panel.locator('[data-testid="dmap-panel"] svg').first().getAttribute('viewBox');
const width = (vb: string | null) => Number((vb ?? '').split(' ')[2]);

async function openPanel(dashboardPage: DashboardPage) {
  const panel = (await dashboardPage.getPanelByTitle('demo-lab L3')).locator;
  await expect(panel.getByTestId('dmap-panel')).toHaveAttribute('data-dmap-cells', '100');
  return panel;
}

test.describe('live zoom on the desktop', () => {
  test('explicit chart pixels follow nested affine geometry through resize, zoom, pan and reset', async ({
    page,
    config,
    createDiagram,
    gotoDashboardPage,
  }, testInfo) => {
    const uid = await createDiagram(config);
    await gotoDashboardPage({ uid });
    const panel = page.getByTestId('dmap-panel');
    await expect(panel.locator('[data-dmap-chart] canvas')).toBeVisible();
    const read = async () => {
      const probe = await panel.evaluate(regionProbe, {
        anchor: '[data-cell-id="chart-1"] rect',
        region: '[data-dmap-chart="chart-1"]',
      });
      const rest = await panel.evaluate((el) => {
        const shape = el.querySelector<SVGGraphicsElement>('[data-cell-id="chart-1"] rect')!;
        const portal = el.querySelector<HTMLElement>('[data-dmap-chart="chart-1"]')!;
        const canvas = portal.querySelector('canvas');
        const pixels = canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
        return {
          painted: pixels?.some((v, i) => i % 4 === 3 && v > 0),
          viewBox: el.querySelector('svg')!.getAttribute('viewBox'),
          screenWidth: shape.getBoundingClientRect().width,
          paintOrder: !!portal.closest('[data-dmap-chart-layer]'),
          pointerEvents: getComputedStyle(portal).pointerEvents,
        };
      });
      return { error: probe.error, width: probe.width, height: probe.height, ...rest };
    };
    const verify = async () => {
      let value = await read();
      await expect
        .poll(async () => {
          value = await read();
          return value.painted;
        })
        .toBe(true);
      expect(value.error).toBeLessThan(0.5);
      expect(value.painted).toBe(true);
      expect(value.width).toBe(180);
      expect(value.height).toBe(70);
      expect(value.paintOrder).toBe(true);
      expect(value.pointerEvents).toBe('none');
      return value;
    };
    const base = await verify();
    await page.setViewportSize({ width: 1100, height: 900 });
    await expect.poll(async () => (await read()).screenWidth).not.toBe(base.screenWidth);
    const resized = await verify();
    const box = (await panel.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await read()).viewBox).not.toBe(resized.viewBox);
    const zoomed = await verify();
    // The v4 chart region takes the pointer for its hover (spec 3.9), so the drag starts on an empty part of the panel.
    const from = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.8 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 35, from.y + 20, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await read()).viewBox).not.toBe(zoomed.viewBox);
    await verify();
    await panel.getByRole('button', { name: 'Reset zoom' }).click();
    await expect.poll(async () => (await read()).viewBox).toBe(resized.viewBox);
    await verify();
    await testInfo.attach('production-geometry', {
      body: JSON.stringify({ base, resized, final: await read() }),
      contentType: 'application/json',
    });
    await testInfo.attach('production-geometry-pixels', { body: await panel.screenshot(), contentType: 'image/png' });
  });
  test('Ctrl+wheel (a trackpad pinch) zooms; the reset button shows and restores the view', async ({
    gotoDashboardPage,
    page,
  }) => {
    if (SHOTS) {
      // a tall viewport: the sticky toolbar of the dashboard must not cover the top of the panel in the screenshot
      await page.setViewportSize({ width: 1280, height: 1000 });
    }
    const panel = await openPanel(await gotoDashboardPage({ uid: 'drawiomap-demo' }));
    const reset = panel.getByRole('button', { name: 'Reset zoom' });
    const base = await viewBox(panel);
    await expect(reset).toHaveCount(0);

    // the plain wheel does not zoom: "Wheel zoom" is off in the demo
    const box = (await panel.getByTestId('dmap-panel').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -100);
    expect(await viewBox(panel)).toBe(base);

    await page.keyboard.down('Control');
    for (let i = 0; i < 5; i++) {
      await page.mouse.wheel(0, -20);
    }
    await page.keyboard.up('Control');
    await expect(reset).toBeVisible();
    expect(width(await viewBox(panel))).toBeLessThan(width(base));
    // a 32 px touch target
    const b = (await reset.boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(32);
    expect(b.height).toBeGreaterThanOrEqual(32);
    if (SHOTS) {
      await page.mouse.move(1, 1);
      await panel.screenshot({ path: `${SHOTS}/zoomed-reset-button.png` });
    }

    await reset.click();
    await expect(reset).toHaveCount(0);
    expect(await viewBox(panel)).toBe(base);
  });

  test('Zoom in and Zoom out buttons step by 5% from initial view with Wheel zoom off, and reverse cleanly (#28)', async ({
    gotoDashboardPage,
    page,
  }) => {
    const panel = await openPanel(await gotoDashboardPage({ uid: 'drawiomap-demo' }));
    const group = panel.getByRole('group', { name: 'Zoom' });
    const zoomIn = group.getByRole('button', { name: 'Zoom in' });
    const zoomOut = group.getByRole('button', { name: 'Zoom out' });
    const reset = group.getByRole('button', { name: 'Reset zoom' });
    const base = await viewBox(panel);
    await expect(zoomIn).toBeVisible();
    await expect(zoomOut).toBeVisible();
    await expect(reset).toHaveCount(0);

    // 32 px touch targets
    for (const btn of [zoomIn, zoomOut]) {
      const b = (await btn.boundingBox())!;
      expect(b.width).toBeGreaterThanOrEqual(32);
      expect(b.height).toBeGreaterThanOrEqual(32);
    }

    // One Zoom in click increases scale by 5% and appends Reset zoom to the group
    await zoomIn.click();
    await expect(reset).toBeVisible();
    expect(width(base) / width(await viewBox(panel))).toBeCloseTo(1.05, 3);

    // A second click compounds predictably; clicking Zoom out twice returns to the base view and hides Reset zoom
    await zoomIn.click();
    expect(width(base) / width(await viewBox(panel))).toBeCloseTo(1.05 * 1.05, 3);
    await zoomOut.click();
    await zoomOut.click();
    await expect(reset).toHaveCount(0);
    expect(await viewBox(panel)).toBe(base);

    // Zooming out from the initial view works and Reset zoom restores
    await zoomOut.click();
    await expect(reset).toBeVisible();
    expect(width(base) / width(await viewBox(panel))).toBeCloseTo(1 / 1.05, 3);
    await reset.click();
    await expect(reset).toHaveCount(0);
    expect(await viewBox(panel)).toBe(base);

    // Plain wheel still does not zoom because Wheel zoom is off
    const box = (await panel.getByTestId('dmap-panel').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -100);
    expect(await viewBox(panel)).toBe(base);
  });

  test('plain wheel zoom scales by total delta rather than event count (#28)', async ({
    page,
    config,
    createDiagram,
    gotoDashboardPage,
  }) => {
    const uid = await createDiagram(config, { zoom: { mode: 'fit', percent: 100, wheel: true, pan: true } });
    await gotoDashboardPage({ uid });
    const panel = page.getByTestId('dmap-panel');
    await expect(panel.locator('svg').first()).toBeVisible();
    const readW = () => panel.locator('svg').first().getAttribute('viewBox').then(width);
    const baseW = await readW();
    const box = (await panel.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;

    // 1 event × -24
    await panel.evaluate(
      (el, pt) => {
        el.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: -24,
            deltaMode: 0,
            clientX: pt.x,
            clientY: pt.y,
            bubbles: true,
            cancelable: true,
          })
        );
      },
      { x: cx, y: cy }
    );
    await expect(panel.getByRole('button', { name: 'Reset zoom' })).toBeVisible();
    const oneScale = baseW / (await readW());

    await panel.getByRole('button', { name: 'Reset zoom' }).click();
    await expect(panel.getByRole('button', { name: 'Reset zoom' })).toHaveCount(0);

    // 24 events × -1, 5 ms apart (same total deltaY = -24; previously gave 9.85×)
    await panel.evaluate(
      async (el, pt) => {
        for (let i = 0; i < 24; i++) {
          el.dispatchEvent(
            new WheelEvent('wheel', {
              deltaY: -1,
              deltaMode: 0,
              clientX: pt.x,
              clientY: pt.y,
              bubbles: true,
              cancelable: true,
            })
          );
          await new Promise((r) => setTimeout(r, 5));
        }
      },
      { x: cx, y: cy }
    );
    await expect(panel.getByRole('button', { name: 'Reset zoom' })).toBeVisible();
    const splitScale = baseW / (await readW());
    expect(splitScale).toBeCloseTo(oneScale, 3);
    expect(splitScale).toBeCloseTo(Math.exp(0.024), 3);
  });

  test(
    'Fit keeps the whole diagram in the panel in view, panel view and panel edit mode, and after a resize',
    { tag: '@matrix' },
    async ({ page, gotoDashboardPage, gotoPanelEditPage }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const fits = async (where: string) => {
        await expect.poll(async () => (await outside(page)).join(' '), { message: where }).toBe('');
      };
      await openPanel(await gotoDashboardPage({ uid: 'drawiomap-demo' }));
      await fits('view');
      await page.setViewportSize({ width: 1000, height: 700 });
      await fits('view after a window resize');
      await page.setViewportSize({ width: 1440, height: 900 });
      await gotoDashboardPage({ uid: 'drawiomap-demo', queryParams: new URLSearchParams({ viewPanel: 'panel-1' }) });
      await expect(page.getByTestId('dmap-panel')).toHaveAttribute('data-dmap-cells', '100');
      await fits('panel view');
      const edit = await gotoPanelEditPage({ dashboard: { uid: 'drawiomap-demo' }, id: '1' });
      await expect(page.getByTestId('dmap-panel')).toHaveAttribute('data-dmap-cells', '100');
      // The corner in panel edit holds the "Edit bindings" button of the split editor (spec 5.1).
      await expect(page.getByTestId('dmap-edit-bindings')).toBeVisible();
      await fits('panel edit');
      await page.setViewportSize({ width: 1100, height: 760 });
      await fits('panel edit after a window resize');
      await page.setViewportSize({ width: 1440, height: 900 });
      await edit.backToDashboard();
      await expect(page).not.toHaveURL(/editPanel=/);
      await expect(page.getByTestId('dmap-panel').first()).toHaveAttribute('data-dmap-cells', /\d+/);
      await expect(page.getByTestId('dmap-edit-bindings')).toHaveCount(0);
      await fits('view after panel edit');
    }
  );
});

/**
 * The panels whose diagram is not inside the stage, or whose stage is not inside the panel. The diagram is the
 * screen box of all svg content (the bounding box of the root); the stage is the box below the status band.
 * The page must show at least one panel with a loaded svg.
 */
async function outside(page: Page) {
  const svgs = page.getByTestId('dmap-panel').locator('[data-testid="dmap-stage"] > svg');
  await expect(svgs.first()).toBeVisible();
  // Grafana rebuilds the panel when it leaves panel edit: the svg may be absent for a moment. The poll retries.
  if ((await svgs.count()) === 0) {
    return ['the svg is not loaded yet'];
  }
  return page.getByTestId('dmap-panel').evaluateAll((wrappers) =>
    wrappers.flatMap((wrapper) => {
      const stageEl = wrapper.querySelector('[data-testid="dmap-stage"]')!;
      const svg = stageEl.querySelector<SVGSVGElement>(':scope > svg');
      if (!svg) {
        return [`${wrapper.getAttribute('data-dmap-hash')}: no svg`];
      }
      const b = svg.getBBox();
      const m = svg.getScreenCTM()!;
      const corners = [
        [b.x, b.y],
        [b.x + b.width, b.y + b.height],
      ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(m));
      const content = new DOMRect(corners[0].x, corners[0].y, corners[1].x - corners[0].x, corners[1].y - corners[0].y);
      const stage = stageEl.getBoundingClientRect();
      const box = wrapper.getBoundingClientRect();
      const panel = wrapper.parentElement!.getBoundingClientRect();
      const inside = (a: DOMRect, c: DOMRect) =>
        a.left >= c.left - 1 && a.top >= c.top - 1 && a.right <= c.right + 1 && a.bottom <= c.bottom + 1;
      return b.width > 0 && b.height > 0 && inside(content, stage) && inside(stage, box) && inside(box, panel)
        ? []
        : [
            `${wrapper.getAttribute('data-dmap-hash')}: diagram ${JSON.stringify(content)} stage ${JSON.stringify(stage)}`,
          ];
    })
  );
}

// Chromium with the iPhone 13 viewport, touch and no hover. The webkit browser of the preset needs a separate worker.
const { defaultBrowserType: _webkit, ...iPhone } = devices['iPhone 13'];

type TouchPoint = { x: number; y: number };

/** Real touch input through the browser input pipeline, so touch-action applies. */
async function touch(page: Page, from: TouchPoint[], to: TouchPoint[], steps = 10) {
  const cdp = await page.context().newCDPSession(page);
  const at = (t: number) => from.map((p, i) => ({ id: i, x: p.x + (to[i].x - p.x) * t, y: p.y + (to[i].y - p.y) * t }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / steps) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test.describe('live zoom on a phone', () => {
  test.use(iPhone);

  test('a one-finger swipe at the configured view does not zoom; a pinch zooms; the reset button restores', async ({
    gotoDashboardPage,
    page,
  }) => {
    const panel = await openPanel(await gotoDashboardPage({ uid: 'drawiomap-demo' }));
    const stage = panel.getByTestId('dmap-panel');
    await stage.scrollIntoViewIfNeeded();
    const reset = panel.getByRole('button', { name: 'Reset zoom' });
    const base = await viewBox(panel);
    await expect(stage).toHaveCSS('touch-action', 'pan-x pan-y');

    let box = (await stage.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const scrollY = await page.evaluate(() => window.scrollY);
    await touch(page, [{ x: cx, y: cy + 40 }], [{ x: cx, y: cy - 40 }]);
    // the page scrolls
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(scrollY);
    await expect(reset).toHaveCount(0);
    expect(await viewBox(panel)).toBe(base);

    box = (await stage.boundingBox())!;
    const my = box.y + box.height / 2;
    await touch(
      page,
      [
        { x: cx - 30, y: my },
        { x: cx + 30, y: my },
      ],
      [
        { x: cx - 120, y: my },
        { x: cx + 120, y: my },
      ]
    );
    await expect(reset).toBeVisible();
    // the panel zooms, the page does not
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
    const zoomed = await viewBox(panel);
    expect(width(zoomed)).toBeLessThan(width(base) / 2);
    await expect(stage).toHaveCSS('touch-action', 'none');

    // one finger pans a zoomed view
    await touch(page, [{ x: cx + 40, y: my }], [{ x: cx - 40, y: my }]);
    await expect.poll(() => viewBox(panel)).not.toBe(zoomed);

    await reset.tap();
    await expect(reset).toHaveCount(0);
    expect(await viewBox(panel)).toBe(base);
  });
});
