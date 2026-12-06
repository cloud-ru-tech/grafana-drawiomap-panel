import { devices, type Page } from '@playwright/test';
import type { ConfigV4 } from '../src/model/v4';
import {
  authoringTargets,
  expect,
  observeQueries,
  promTarget,
  svg,
  test,
  type DiagramPanel,
  type PanelTarget,
} from './authoring-fixtures';

/** The authoring targets with some targets replaced (by refId). */
function targetsWith(...replace: PanelTarget[]): PanelTarget[] {
  return authoringTargets().map((t) => replace.find((r) => r.refId === t.refId) ?? t);
}

/** A health series of router-1 and router-2, with the given values. */
const health = (router1: string, router2: string) =>
  `label_replace(${router1}, "device", "router-1", "", "") or label_replace(${router2}, "device", "router-2", "", "")`;

test('visible health becomes stale without another response or network request', async ({
  page,
  config,
  createDiagram,
  gotoDashboardPage,
}) => {
  // An instant query is never stale (spec 3.5). A range query has a step of 5 s at least (the datasource `timeInterval`),
  // so its last sample is up to 5 s old at the first load. The route moves the last sample of each series to the
  // moment of the response: it is fresh at the first load and stale 3 s later, with no dependence on the step.
  config.classes.routers.freshness = '3s';
  const uid = await createDiagram(config);
  await page.route('**/api/ds/query*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    type Frame = { schema: { fields: Array<{ type: string }> }; data: { values: number[][] } };
    for (const result of Object.values<{ frames?: Frame[] }>(body.results ?? {})) {
      for (const frame of result.frames ?? []) {
        const times = frame.data.values[0];
        if (frame.schema.fields[0]?.type !== 'time' || !times?.length) {
          continue;
        }
        const shift = Date.now() - times[times.length - 1];
        frame.data.values[0] = times.map((time) => time + shift);
      }
    }
    await route.fulfill({ response, json: body });
  });
  const requests = observeQueries(page);
  await gotoDashboardPage({ uid });
  const device = page.getByTestId('dmap-panel').locator('[data-cell-id="device-1"]');
  await expect(device).toHaveAttribute('data-dmap-status', 'normal');
  const count = requests.length;
  await expect(device).toHaveAttribute('data-dmap-status', 'stale', { timeout: 15_000 });
  expect(requests).toHaveLength(count);
});

test('a chart region follows a nested affine anchor through fit, resize, pan and zoom', async ({
  page,
  config,
  createDiagram,
  gotoDashboardPage,
}, testInfo) => {
  // The sanitiser drops the style element of the diagram: the page keeps its opacity.
  const uid = await createDiagram(config, {
    svg: svg.replace('</svg>', '<style>body { opacity: 0.25 }</style></svg>'),
  });
  await gotoDashboardPage({ uid });
  const panel = page.getByTestId('dmap-panel');
  await expect(panel).toHaveAttribute('data-dmap-cells', '7');
  await expect(panel.getByTestId('dmap-chart')).toBeVisible();
  const read = () =>
    panel.evaluate((el) => {
      const anchor = el.querySelector<SVGRectElement>('[data-cell-id="chart-1"] rect')!;
      const region = el.querySelector<HTMLElement>('[data-dmap-chart="chart-1"]')!;
      /** The client points of a region (HTML on the chart plane): the box of its clip, the plane, the region. */
      const regionPoint = (region: HTMLElement, x: number, y: number) => {
        const plane = region.parentElement!;
        const clip = plane.parentElement!.getBoundingClientRect();
        const matrix = (node: Element) => {
          const t = getComputedStyle(node).transform;
          return t === 'none' ? new DOMMatrix() : new DOMMatrix(t);
        };
        const p = matrix(plane).multiply(matrix(region)).transformPoint(new DOMPoint(x, y));
        return [p.x + clip.left, p.y + clip.top];
      };
      const regionQuad = (region: HTMLElement) => {
        const [w, h] = [region.offsetWidth, region.offsetHeight];
        return [
          [0, 0],
          [w, 0],
          [0, h],
          [w, h],
        ].map(([x, y]) => regionPoint(region, x, y));
      };
      const quad = (node: SVGGraphicsElement) => {
        const b = node.getBBox();
        const m = node.getScreenCTM()!;
        return [
          [b.x, b.y],
          [b.x + b.width, b.y],
          [b.x, b.y + b.height],
          [b.x + b.width, b.y + b.height],
        ].map(([x, y]) => {
          const p = new DOMPoint(x, y).matrixTransform(m);
          return [p.x, p.y];
        });
      };
      const expected = quad(anchor);
      const actual = regionQuad(region);
      // A region whose cell is off the screen has no chart. After a resize Grafana moves the panel one frame late,
      // so for that frame the cell can be outside the window.
      const chart = el.querySelector<HTMLElement>('[data-testid="dmap-chart"]');
      // a point of the region in its own coordinates: is the chart the top element there?
      const hit = (x: number) => {
        const [px, py] = regionPoint(region, x, 30);
        return document.elementFromPoint(px, py)?.closest('[data-testid="dmap-chart"]') != null;
      };
      const pixels = [...(chart?.querySelectorAll('canvas') ?? [])].some((canvas) => {
        const data = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
        return data?.some((v, i) => i % 4 === 3 && v > 0);
      });
      const ctm = anchor.getScreenCTM()!;
      return {
        error: Math.max(...actual.flatMap((p, i) => p.map((v, k) => Math.abs(v - expected[i][k])))),
        localWidth: region.offsetWidth,
        localHeight: region.offsetHeight,
        // the region is HTML over the svg (WebKit draws positioned HTML in a foreignObject at the wrong place)
        paintOrder:
          !!region.closest('[data-dmap-chart-layer]') && !el.querySelector('svg foreignObject[data-dmap-chart]'),
        pixels,
        inside: hit(177),
        outside: hit(200),
        color: chart && getComputedStyle(chart).color,
        fontSize: chart && getComputedStyle(chart).fontSize,
        svgOverflow: getComputedStyle(el.querySelector('svg')!).overflow,
        matrix: [ctm.a, ctm.b, ctm.c, ctm.d],
        box: anchor.getBoundingClientRect().toJSON(),
        viewBox: el.querySelector('svg')!.getAttribute('viewBox'),
      };
    });
  const verify = async () => {
    await expect.poll(async () => (await read()).pixels).toBe(true);
    const g = await read();
    expect(g.error).toBeLessThan(0.5);
    expect(g.localWidth).toBe(180);
    expect(g.localHeight).toBe(70);
    expect(g.paintOrder).toBe(true);
    expect(g.pixels).toBe(true);
    return g;
  };
  const fitted = await verify();
  // the anchor is rotated and skewed
  expect(Math.abs(fitted.matrix[1])).toBeGreaterThan(0.01);
  expect(Math.abs(fitted.matrix[2])).toBeGreaterThan(0.01);
  // the region uses the theme font and colour, not the font and colour of the cell
  expect(fitted.fontSize).toBe('12px');
  expect(fitted.color).not.toBe('rgb(1, 2, 3)');
  expect(fitted.svgOverflow).toBe('hidden');
  await expect(page.locator('body')).toHaveCSS('opacity', '1');
  // the clip path of the cell clips the region
  expect(fitted.inside).toBe(true);
  expect(fitted.outside).toBe(false);
  await page.setViewportSize({ width: 450, height: 950 });
  await expect.poll(async () => (await read()).box.width).not.toBe(fitted.box.width);
  const narrow = await verify();
  await page.setViewportSize({ width: 1450, height: 950 });
  await expect.poll(async () => (await read()).box.width).not.toBe(narrow.box.width);
  const resized = await verify();
  const box = (await panel.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 100);
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await read()).viewBox).not.toBe(resized.viewBox);
  const zoomed = await verify();
  /**
   * Mid-gesture: a pan or zoom frame moves the plane of the regions from its last read and the new viewBox, with no
   * read of the screen CTM of the root after the first frame of the gesture. `track` counts those reads and logs the
   * count at each live viewBox write (a batch of the viewBox only; a commit also writes the size), after the observer
   * of the chart plane ran (it was made first, so it is notified first).
   */
  const track = () =>
    panel.evaluate((el) => {
      const root = el.querySelector('svg')!;
      const w = window as unknown as { dmapReads: number; dmapLive: number[]; dmapWatch?: MutationObserver };
      w.dmapReads = 0;
      w.dmapLive = [];
      root.getScreenCTM = () => {
        w.dmapReads++;
        return SVGSVGElement.prototype.getScreenCTM.call(root);
      };
      w.dmapWatch?.disconnect();
      w.dmapWatch = new MutationObserver((records) => {
        if (records.every((r) => r.attributeName === 'viewBox')) {
          w.dmapLive.push(w.dmapReads);
        }
      });
      w.dmapWatch.observe(root, {
        attributes: true,
        attributeFilter: ['viewBox', 'width', 'height', 'style', 'preserveAspectRatio'],
      });
    });
  /** The live log, and the client boxes of the cell rect and of its region (left, top, right, bottom). */
  const sample = () =>
    panel.evaluate((el) => {
      const anchor = el.querySelector<SVGRectElement>('[data-cell-id="chart-1"] rect')!.getBoundingClientRect();
      const region = el.querySelector<HTMLElement>('[data-dmap-chart="chart-1"]')!.getBoundingClientRect();
      const side = (r: DOMRect) => [r.left, r.top, r.right, r.bottom];
      return {
        live: (window as unknown as { dmapLive: number[] }).dmapLive.slice(),
        cell: side(anchor),
        region: side(region),
      };
    });
  /**
   * The region is on its cell during the gesture. With `cached`, at least one live frame after the first read no screen
   * CTM of the root: under load a frame can come after the gesture gap and read again, so the test asks for one cached
   * frame, not for all of them.
   */
  const midGesture = async (s: Awaited<ReturnType<typeof sample>>, cached: boolean) => {
    expect(s.live.length).toBeGreaterThanOrEqual(1);
    if (cached) {
      expect(s.live.some((reads, i) => i > 0 && reads === s.live[i - 1])).toBe(true);
    }
    s.cell.forEach((v, k) => expect(Math.abs(v - s.region[k])).toBeLessThan(0.5));
    expect((await read()).error).toBeLessThan(0.5);
  };
  // a drag: one burst of moves with the button down, checked before the button goes up (each step of the burst is a
  // round trip to the browser, so only the place is checked here; the wheel stream below checks the cached frames)
  await track();
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + 115, { steps: 6 });
  await midGesture(await sample(), false);
  await page.mouse.up();
  await expect.poll(async () => (await read()).viewBox).not.toBe(zoomed.viewBox);
  await verify();
  // a wheel stream: four events one frame apart (under the 120 ms settle of the stream), checked in the same task as
  // the last one, before the stream commits
  await track();
  const wheel = await panel.evaluate(async (el) => {
    const root = el.querySelector('svg')!;
    const r = root.getBoundingClientRect();
    const at = { clientX: r.left + r.width / 2, clientY: r.top + 100 };
    for (let i = 0; i < 4; i++) {
      if (i) {
        await new Promise((done) => setTimeout(done, 16));
      }
      root.dispatchEvent(new WheelEvent('wheel', { ...at, deltaY: -40, bubbles: true, cancelable: true }));
    }
    // the observers of the last write run in this microtask checkpoint
    await Promise.resolve();
    const anchor = el.querySelector<SVGRectElement>('[data-cell-id="chart-1"] rect')!.getBoundingClientRect();
    const region = el.querySelector<HTMLElement>('[data-dmap-chart="chart-1"]')!.getBoundingClientRect();
    const side = (b: DOMRect) => [b.left, b.top, b.right, b.bottom];
    return {
      live: (window as unknown as { dmapLive: number[] }).dmapLive.slice(),
      cell: side(anchor),
      region: side(region),
    };
  });
  expect(wheel.live.length).toBeGreaterThanOrEqual(2);
  await midGesture(wheel, true);
  await panel.getByRole('button', { name: 'Reset zoom' }).click();
  await expect.poll(async () => (await read()).viewBox).toBe(resized.viewBox);
  await verify();
  const screenshot = testInfo.outputPath('chart-region-geometry.png');
  await panel.screenshot({ path: screenshot });
  await testInfo.attach('chart-region-geometry', { path: screenshot, contentType: 'image/png' });
});

test('a drag that starts on a chart region pans the diagram, and a hover still reads the chart', async ({
  page,
  config,
  createDiagram,
  gotoDashboardPage,
}) => {
  const uid = await createDiagram(config);
  await gotoDashboardPage({ uid });
  const panel = page.getByTestId('dmap-panel');
  const chart = panel.getByTestId('dmap-chart');
  await expect(chart.locator('canvas').first()).toBeVisible();
  const viewBox = () => panel.locator('svg').first().getAttribute('viewBox');
  // zoom in first: a fitted diagram has no room to pan
  const fitted = await viewBox();
  const box = (await chart.boundingBox())!;
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.wheel(0, -100);
  await expect.poll(viewBox).not.toBe(fitted);
  await expect.poll(async () => (await chart.boundingBox())!.width).toBeGreaterThan(box.width);
  const before = await viewBox();
  // a hover with no drag reads the chart and does not move the view
  await page.mouse.move(start.x, start.y);
  await page.mouse.move(start.x + 5, start.y);
  await expect(page.getByTestId('dmap-chart-tooltip')).toBeVisible();
  expect(await viewBox()).toBe(before);
  // a drag from the chart pans the diagram
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 30, { steps: 6 });
  await page.mouse.up();
  await expect.poll(viewBox).not.toBe(before);
  await expect(panel.getByRole('button', { name: 'Reset zoom' })).toBeVisible();
  // a click with no drag on the chart does not move the view, and the chart still reads the pointer
  const panned = await viewBox();
  const moved = (await chart.boundingBox())!;
  await page.mouse.click(moved.x + moved.width / 2, moved.y + moved.height / 2);
  await page.mouse.move(moved.x + moved.width / 2 + 5, moved.y + moved.height / 2);
  await expect(page.getByTestId('dmap-chart-tooltip')).toBeVisible();
  expect(await viewBox()).toBe(panned);
});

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

test.describe('a chart region on a phone', () => {
  test.use(iPhone);

  test('on a zoomed view one finger on a chart scrubs it and does not pan; two fingers pinch', async ({
    page,
    config,
    createDiagram,
    gotoDashboardPage,
  }) => {
    const uid = await createDiagram(config);
    await gotoDashboardPage({ uid });
    const panel = page.getByTestId('dmap-panel');
    const chart = panel.getByTestId('dmap-chart');
    await expect(chart.locator('canvas').first()).toBeVisible();
    await chart.scrollIntoViewIfNeeded();
    const viewBox = () => panel.locator('svg').first().getAttribute('viewBox');
    const fitted = await viewBox();
    // two fingers on the chart pinch the diagram
    let box = (await chart.boundingBox())!;
    const cy = box.y + box.height / 2;
    const cx = box.x + box.width / 2;
    await touch(
      page,
      [
        { x: cx - 20, y: cy },
        { x: cx + 20, y: cy },
      ],
      [
        { x: cx - 80, y: cy },
        { x: cx + 80, y: cy },
      ]
    );
    await expect.poll(viewBox).not.toBe(fitted);
    await expect(panel).toHaveCSS('touch-action', 'none');
    // the view settles after the pinch: the panel writes the view in an animation frame, so three frames show a change
    await expect(async () => {
      const before = await viewBox();
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          )
      );
      expect(await viewBox()).toBe(before);
    }).toPass();
    const zoomed = await viewBox();
    // one finger across the part of the chart inside the panel reads the samples; the view stays
    box = (await chart.boundingBox())!;
    const inside = (await panel.boundingBox())!;
    const top = Math.max(box.y, inside.y);
    const y = (top + Math.min(box.y + box.height, inside.y + inside.height)) / 2;
    const left = Math.max(box.x, inside.x) + 10;
    const right = Math.min(box.x + box.width, inside.x + inside.width) - 10;
    await touch(page, [{ x: left, y }], [{ x: right, y }]);
    await expect(page.getByTestId('dmap-chart-tooltip')).toBeVisible();
    expect(await viewBox()).toBe(zoomed);
  });
});

const STATES = [
  'normal',
  'partial outage',
  'widespread outage',
  'zero',
  'missing',
  'stale',
  'loading',
  'error',
] as const;
type State = (typeof STATES)[number];

/** The loading panel gets its own expression, so the route holds only its query. */
const LOADING_EXPR = 'vector(1) + 0';
/** A health series of the link: link-1 has key=node-rtr-a and port=wan1, and the link class matches job and device. */
const LINK_HEALTH = 'label_replace(label_replace(vector(0), "job", "node-rtr-a", "", ""), "device", "wan1", "", "")';

/** The panel of one state: the authoring config and targets, with the change that gives the state. */
function statePanel(base: ConfigV4, state: State): DiagramPanel {
  const config = structuredClone(base);
  // The dashboard does not refresh: with the default freshness (3x) each cell turns stale during the test.
  config.freshness = '1h';
  const expr =
    state === 'error'
      ? 'vector('
      : state === 'missing'
        ? 'absent(vector(1))'
        : state === 'partial outage'
          ? health('vector(0)', 'vector(1)')
          : state === 'widespread outage'
            ? `${health('vector(0)', 'vector(0)')} or ${LINK_HEALTH}`
            : health(state === 'loading' ? LOADING_EXPR : 'vector(1)', 'vector(1)');
  const replace = [promTarget('health', expr)];
  if (state === 'widespread outage') {
    // the link takes the status too: its halves show the status colour over the colour of the traffic
    config.overrides['link-1'] = { status: 'health' };
  }
  if (state === 'stale') {
    config.classes.routers.freshness = '1ms';
  }
  if (state === 'zero') {
    replace.push(promTarget('trend', 'label_replace(vector(0), "device", "trend", "", "")'));
  }
  return { config, title: state, targets: targetsWith(...replace) };
}

// One dashboard per theme holds a panel for each state. The theme is on the first load, and one page load serves all
// states. Each check and each screenshot stays inside its own panel.
for (const theme of ['light', 'dark'] as const) {
  test.describe(`desktop ${theme}`, () => {
    // Tall enough for all nine panels (752 px each): Grafana mounts a panel below the fold only when it scrolls in.
    test.use({ viewport: { width: 1450, height: 7800 } });
    test(`reasons stay visible and charts remain explicit in every state, and a crowded topology keeps a widespread reason readable`, async ({
      page,
      config,
      createDiagram,
      gotoDashboardPage,
    }, testInfo) => {
      test.setTimeout(150_000);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/api/ds/query*', async (route) => {
        if (route.request().postData()?.includes(LOADING_EXPR)) {
          await gate;
        }
        await route.continue().catch(() => {});
      });
      const uid = await createDiagram(config, {
        panels: [
          ...STATES.map((state) => statePanel(config, state)),
          {
            config: { ...config, freshness: '1h' },
            title: 'crowded',
            svg: svg.replace('translate(35 35)', 'translate(0 0)'),
            targets: targetsWith(promTarget('health', health('vector(0)', 'vector(0)'))),
          },
        ],
      });
      try {
        const dashboard = await gotoDashboardPage({ uid, queryParams: new URLSearchParams({ theme }) });
        const open = async (title: string) => {
          const frame = dashboard.getPanelByTitle(title).locator;
          const panel = frame.getByTestId('dmap-panel');
          await expect(panel).toHaveCSS('color-scheme', theme);
          return panel;
        };
        const shoot = async (panel: Awaited<ReturnType<typeof open>>, name: string) => {
          // A review aid: each PNG costs a screenshot of an 11 MP page and an attachment in the report.
          if (!process.env.DMAP_SCREENSHOTS) {
            return;
          }
          const screenshot = testInfo.outputPath(`${name}-${theme}.png`);
          await panel.screenshot({ path: screenshot });
          await testInfo.attach(`${name}-${theme}`, { path: screenshot, contentType: 'image/png' });
        };

        for (const state of STATES) {
          await test.step(`${state}: reasons stay visible and charts remain explicit`, async () => {
            if (state === 'loading') {
              // Draw before data (on by default): while the query waits, the diagram shows with the device in the grey
              // loading look. The first load is not a problem: no status band and no problem icon. After the response
              // the panel shows the data.
              const frame = dashboard.getPanelByTitle(state).locator;
              await expect(frame).toBeVisible();
              const waiting = await open(state);
              await expect(waiting.locator('[data-cell-id="device-1"]')).toHaveAttribute('data-dmap-status', 'missing');
              await expect(waiting.locator('[data-cell-id="device-1"]')).toHaveAttribute(
                'data-dmap-reason',
                'Loading data'
              );
              await expect(waiting.getByTestId('dmap-status-band')).toHaveCount(0);
              await expect(waiting.getByTestId('dmap-problem-icon')).toHaveCount(0);
              await shoot(waiting, 'loading-before-data');
              release();
            }
            const panel = await open(state);
            const device = panel.locator('[data-cell-id="device-1"]');
            const expected = state.includes('outage')
              ? 'critical'
              : state === 'stale'
                ? 'stale'
                : ['missing', 'error'].includes(state)
                  ? 'missing'
                  : 'normal';
            await expect(device).toHaveAttribute('data-dmap-status', expected);
            if (state === 'partial outage') {
              await expect(panel.locator('[data-cell-id="device-2"]')).toHaveAttribute('data-dmap-status', 'normal');
            }
            const rect = device.locator('rect').first();
            if (state === 'widespread outage') {
              await expect(panel.locator('.dmap-status-marker')).toHaveCount(0);
              const icon = panel.getByTestId('dmap-problem-icon');
              await expect(icon).toHaveAttribute('aria-label', '1 problem');
              await icon.hover();
              await expect(page.getByTestId('dmap-problem-tooltip')).toContainText(
                '3 cells are critical: query health'
              );
              await page.mouse.move(1, 1);
              // the status paints the device: a border twice the default width in the status colour, a tinted fill
              await expect(rect).toHaveCSS('stroke-width', '2px');
              const paint = await rect.evaluate((el) => ({
                stroke: el.style.stroke,
                fill: getComputedStyle(el).fill,
                drawn: el.getAttribute('fill'),
              }));
              expect(paint.stroke).not.toBe('');
              expect(paint.fill).toMatch(/^rgb\(/);
              expect(paint.fill).not.toBe('rgb(213, 232, 212)');
              expect(paint.drawn).toBe('#d5e8d4');
              // and the link: both halves in the same status colour, over the colour of the traffic
              const halves = panel.locator('.dmap-half[data-dmap-cell="link-1"]');
              await expect(halves).toHaveCount(2);
              const deviceStroke = await rect.evaluate((el) => getComputedStyle(el).stroke);
              await expect
                .poll(() => halves.evaluateAll((els) => els.map((el) => getComputedStyle(el).stroke)))
                .toEqual([deviceStroke, deviceStroke]);
              await expect(halves.first()).toHaveAttribute('data-dmap-status', 'ok');
            }
            if (state === 'normal') {
              // v4 paints a normal status too, in the exact colour of its threshold step (spec 3.4)
              await expect(rect).toHaveCSS('stroke', theme === 'dark' ? 'rgb(115, 191, 105)' : 'rgb(86, 166, 75)');
            }
            if (expected !== 'normal') {
              const icon = panel.getByTestId('dmap-problem-icon');
              await expect(icon).toBeVisible();
              await icon.hover();
              const text = state.includes('outage')
                ? /critical: query health/
                : state === 'missing'
                  ? /no data: query health/
                  : state === 'error'
                    ? /VictoriaMetrics rejects query health/
                    : state === 'stale'
                      ? /old data: query health/
                      : /./;
              await expect(page.getByTestId('dmap-problem-tooltip')).toContainText(text);
              await page.mouse.move(1, 1);
            }
            if (state === 'stale') {
              await expect(device).toHaveAttribute('aria-label', /Sample is stale/);
            }
            // one chart region, on the chart cell only, and no card
            const region = panel.getByTestId('dmap-chart');
            await expect(region).toHaveCount(1);
            await expect(panel.locator('[data-dmap-chart]')).toHaveAttribute('data-dmap-chart', 'chart-1');
            await expect(panel.getByTestId('dmap-card')).toHaveCount(0);
            if (state === 'zero') {
              // a series of zeros is data, not "no data"
              await expect(region).toContainText('0');
              await expect(region.locator('[data-state="ready"]')).toBeVisible();
            }
            await expect(region.locator('canvas')).toBeVisible();
            await shoot(panel, state);
          });
        }

        await test.step('crowded topology keeps a widespread reason readable', async () => {
          const panel = await open('crowded');
          const icon = panel.getByTestId('dmap-problem-icon');
          await expect(icon).toBeVisible();
          await icon.hover();
          await expect(page.getByTestId('dmap-problem-tooltip')).toContainText('2 cells are critical: query health');
          await page.mouse.move(1, 1);
          // the two down devices are painted, nothing is drawn on top of the diagram
          await expect(panel.locator('[data-cell-id^="device-"][data-dmap-status="critical"]')).toHaveCount(2);
          await expect(panel.locator('.dmap-status-marker')).toHaveCount(0);
          await shoot(panel, 'crowded');
        });
      } finally {
        release();
      }
    });
  });
}

test('a chart with background none draws on the diagram; its colours follow the theme', async ({
  page,
  config,
  createDiagram,
  gotoDashboardPage,
}, testInfo) => {
  const look: ConfigV4 = structuredClone(config);
  look.classes['trend-region'].chart = {
    kind: 'history',
    label: 'Standalone trend',
    query: 'trend',
    background: 'none',
    colors: ['light-dark(#c4162a, #ff7383)'],
  };
  const uid = await createDiagram(look);
  for (const theme of ['dark', 'light']) {
    await gotoDashboardPage({ uid, queryParams: new URLSearchParams({ theme }) });
    const panel = page.getByTestId('dmap-panel');
    const chart = panel.getByTestId('dmap-chart');
    await expect(chart.locator('canvas')).toBeVisible();
    await expect(chart).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const shot = testInfo.outputPath(`chart-look-${theme}.png`);
    await chart.screenshot({ path: shot });
    await testInfo.attach(`chart-look-${theme}`, { path: shot, contentType: 'image/png' });
  }
});
