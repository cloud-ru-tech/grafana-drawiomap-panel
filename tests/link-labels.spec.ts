import fs from 'node:fs';
import type { DashboardPage } from '@grafana/plugin-e2e';
import { devices, type Locator, type Page } from '@playwright/test';
import type { BindingConfig, LinkLabelMode } from '../src/config/v4';
import { demoConfig, handDrawnConfig } from '../src/fixtures/demo-config';
import { pointOnHalf, touch } from './authoring-controls';
import { refreshAndSettle } from './authoring-controls';
import { expect, test, promTarget, withDemoBindings, type DiagramPanel, type PanelTarget } from './authoring-fixtures';

/*
 * The link value labels (docs/superpowers/specs/2026-10-25-link-value-labels-design.md, section 8). The demo L3
 * sheet and the hand-drawn sheet with the demo panel queries, the WAN class labelled; the provisioned demo
 * dashboard keeps the default (no labels).
 */

const ISP_A = 'pg-link~isp-a:pppoe->rtr-a:wan1';
// A desktop viewport in which the fitted L3 sheet (1113 × 638 units) renders at about 1 px per unit: at 1280 × 720 the
// panel height gives 0.78 px per unit, under the 7 px rule, and the layer hides (as it should).
test.use({ viewport: { width: 1600, height: 1000 } });
const SHOTS = process.env.DMAP_SCREENSHOTS; // a directory: write the screenshots there
const demoSvg = fs.readFileSync('fixtures/demo/svg/demo-l3.svg', 'utf8');
const handSvg = fs.readFileSync('fixtures/demo/svg/hand-drawn.svg', 'utf8');

/** Reuse the v4 demo targets and field config, including both traffic directions. */
const demoPanel: { targets: PanelTarget[]; fieldConfig: { defaults: Record<string, unknown>; overrides: unknown[] } } =
  JSON.parse(fs.readFileSync('provisioning/dashboards/demo.json', 'utf8')).panels[0];
const demoTargets = (datasource: { uid: string; type: string }) =>
  demoPanel.targets.map((target) => promTarget(target.refId, String(target.expr), { ...target, datasource }));
const fieldConfig = demoPanel.fieldConfig;

function labelledConfig(base: BindingConfig, className: string, mode: LinkLabelMode): BindingConfig {
  const config = structuredClone(base);
  config.classes[className].linkLabel = mode;
  return config;
}
const demoL3Config = (mode: LinkLabelMode) => labelledConfig(demoConfig, 'wan', mode);
const handDrawnLabels = (mode: LinkLabelMode) => labelledConfig(handDrawnConfig, 'hand-links', mode);

const labelsOf = (panel: Locator) => panel.locator('text.dmap-link-label');
const label = (panel: Locator, cell: string, half: 'a2b' | 'b2a') =>
  panel.locator(`text.dmap-link-label[data-dmap-cell="${cell}"][data-dmap-half="${half}"]`);
const layerOf = (panel: Locator) => panel.locator('g.dmap-link-labels');
type Box = { x: number; y: number; width: number; height: number };
/**
 * The box of an element on the page, by getBoundingClientRect. Playwright `boundingBox()` gives a wrong place in WebKit
 * for a rotated SVG text (a value label along a vertical link), so a hover there would miss the label.
 */
const clientBox = (el: Locator): Promise<Box> =>
  el.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
/** A click at the middle of the client box (see clientBox). */
async function tap(page: Page, el: Locator) {
  const box = await clientBox(el);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

const intersects = (a: Box, b: Box, tolerance = 1) =>
  a.x + tolerance < b.x + b.width &&
  b.x + tolerance < a.x + a.width &&
  a.y + tolerance < b.y + b.height &&
  b.y + tolerance < a.y + a.height;
/** The client boxes of the visible elements of a locator. */
async function boxes(locator: Locator): Promise<Box[]> {
  return locator.evaluateAll((els) =>
    els
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }))
  );
}

/** Which side of its half a label stands on: the sign of the cross product with the nearest half segment. */
async function sideOf(panel: Locator, cell: string, half: 'a2b' | 'b2a') {
  return panel.locator(`[data-dmap-cell="${cell}"][data-dmap-half="${half}"]`).evaluateAll((els) => {
    const text = els.find((el) => el.localName === 'text') as SVGTextElement;
    const line = els.find((el) => el.localName === 'polyline') as SVGPolylineElement;
    const centre = { x: Number(text.getAttribute('x')), y: Number(text.getAttribute('y')) };
    const pts = (line.getAttribute('points') ?? '')
      .split(' ')
      .map((p) => p.split(',').map(Number))
      .map(([x, y]) => ({ x, y }));
    let best = { distance: Infinity, sign: 0 };
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((centre.x - a.x) * dx + (centre.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const distance = Math.hypot(a.x + t * dx - centre.x, a.y + t * dy - centre.y);
      if (distance < best.distance) {
        // the sign against the reading direction (the heading of the gravity rule), not the drawing direction
        // (the page cannot import `runHeading`: this is its rule, with the limit 60° and the slack 0.5°)
        const folded = dx < 0 ? -dy : dy;
        const lean = Math.abs(dx) <= 0.01 ? -90 : (Math.atan2(folded, Math.abs(dx)) * 180) / Math.PI;
        const degrees = lean > 60.5 ? lean - 180 : lean;
        const forward = dx * Math.cos((degrees * Math.PI) / 180) + dy * Math.sin((degrees * Math.PI) / 180) > 0;
        best = { distance, sign: Math.sign((dx * (centre.y - a.y) - dy * (centre.x - a.x)) * (forward ? 1 : -1)) };
      }
    }
    return best.sign;
  });
}

/** The fixtures a labelled dashboard needs, by shape, so that a test passes its own destructured fixtures. */
interface LabelFixtures {
  createDiagram: (
    config: BindingConfig,
    settings: {
      panels: DiagramPanel[];
      targets: PanelTarget[];
      fieldConfig: typeof fieldConfig;
      height: number;
      zoom: Record<string, unknown>;
      refresh?: string;
      options?: Record<string, unknown>;
    }
  ) => Promise<string>;
  gotoDashboardPage: (args: { uid: string }) => Promise<DashboardPage>;
  readProvisionedDataSource: (args: { fileName: string }) => Promise<{ uid: string; type: string }>;
}

/**
 * Waits until the label is placed and shows its value. Draw before data mounts the panel before the first query result:
 * the labels are then placed with no text (a reserved slot), and the value comes with the data.
 */
async function placedWithValue(text: Locator) {
  await expect(text).toHaveAttribute('data-dmap-placed-at', /\d+/);
  await expect(text).toHaveText(/\S/);
}

async function openLabelled(
  mode: LinkLabelMode,
  fixtures: LabelFixtures,
  settings: {
    zoom?: Record<string, unknown>;
    height?: number;
    refresh?: string;
    /** panel options besides the config, the diagram and the zoom */
    options?: Record<string, unknown>;
    /** the SVG of the L3 panel in place of the demo SVG */
    svg?: string;
  } = {}
) {
  const { createDiagram, gotoDashboardPage, readProvisionedDataSource } = fixtures;
  const prom = await readProvisionedDataSource({ fileName: 'victoriametrics.yaml' });
  const datasource = { uid: prom.uid, type: prom.type };
  const uid = await createDiagram(demoL3Config(mode), {
    panels: [
      { config: demoL3Config(mode), svg: settings.svg ?? demoSvg, title: 'labels L3' },
      { config: handDrawnLabels(mode), svg: handSvg, title: 'labels hand-drawn' },
    ],
    targets: demoTargets(datasource),
    fieldConfig,
    height: settings.height ?? 18,
    zoom: settings.zoom ?? { mode: 'fit', wheel: true, pan: true },
    refresh: settings.refresh,
    options: settings.options,
  });
  const dashboardPage = await gotoDashboardPage({ uid });
  const panel = (await dashboardPage.getPanelByTitle('labels L3')).locator;
  const hand = (await dashboardPage.getPanelByTitle('labels hand-drawn')).locator;
  await placedWithValue(label(panel, ISP_A, 'a2b'));
  /** Grafana renders a panel below the fold when it scrolls into view: bring the hand-drawn panel up and wait. */
  const showHand = async () => {
    await hand.scrollIntoViewIfNeeded();
    await placedWithValue(label(hand, 'edge-ab', 'a2b'));
  };
  return { uid, dashboardPage, panel, hand, showHand };
}

test('percent: each WAN half reads its percent, both labels on one side of the edge', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
}) => {
  const { panel } = await openLabelled('percent', { createDiagram, gotoDashboardPage, readProvisionedDataSource });
  await expect(label(panel, ISP_A, 'a2b')).toHaveText('41%');
  await expect(label(panel, ISP_A, 'b2a')).toHaveText(/^\d+%$/);
  await expect(label(panel, ISP_A, 'a2b')).toHaveAttribute('data-dmap-mode', 'percent');
  expect(await sideOf(panel, ISP_A, 'a2b')).toBe(await sideOf(panel, ISP_A, 'b2a'));
  // no LAN label: the LAN class disables labels; the three bound WAN links have two halves each
  await expect(labelsOf(panel)).toHaveCount(6);
  for (const el of await labelsOf(panel).all()) {
    expect(await el.getAttribute('data-dmap-cell')).toMatch(/rtr-(a|b):(wan1|wan2|wan3|pppoe)$/);
  }
  if (SHOTS) {
    await panel.screenshot({ path: `${SHOTS}/link-labels-percent.png` });
  }
});

test('value: the a2b text of the WAN link is the reading in the unit of the field', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
}) => {
  const { panel, hand, showHand } = await openLabelled('value', {
    createDiagram,
    gotoDashboardPage,
    readProvisionedDataSource,
  });
  await expect(label(panel, ISP_A, 'a2b')).toHaveText(/^41(\.\d)? Mb\/s$/);
  await expect(label(panel, ISP_A, 'a2b')).toHaveAttribute('data-dmap-mode', 'value');
  if (SHOTS) {
    await panel.screenshot({ path: `${SHOTS}/link-labels-value.png` });
  }
  await showHand();
  await expect(label(hand, 'edge-ab', 'a2b')).toHaveText(/^41(\.\d)? Mb\/s$/);
});

test('no label overlaps a port pill, a label chip or a plain node body', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
}) => {
  const { panel, hand, showHand } = await openLabelled('percent', {
    createDiagram,
    gotoDashboardPage,
    readProvisionedDataSource,
  });
  const placed = await boxes(labelsOf(panel).locator('visible=true'));
  expect(placed.length).toBeGreaterThan(4);
  const pills = await boxes(panel.locator('g[data-cell-id^="pg-port"] rect'));
  const chips = await boxes(panel.locator('g[data-cell-id^="pg-linkLabel"]'));
  for (const box of placed) {
    for (const other of [...pills, ...chips]) {
      expect(intersects(box, other), JSON.stringify({ box, other })).toBe(false);
    }
  }
  // the labels do not overlap each other either
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      expect(intersects(placed[i], placed[j]), JSON.stringify([placed[i], placed[j]])).toBe(false);
    }
  }
  // the hand-drawn sheet: no label on a node body
  await showHand();
  const handLabels = await boxes(labelsOf(hand).locator('visible=true'));
  expect(handLabels.length).toBeGreaterThan(0);
  const bodies = await boxes(hand.locator('g[data-cell-id^="node-"] :is(rect, ellipse)'));
  for (const box of handLabels) {
    for (const body of bodies) {
      expect(intersects(box, body), JSON.stringify({ box, body })).toBe(false);
    }
  }
});

test('a tap on a label opens the card of its link, not of the group under it', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
  page,
}) => {
  const { panel } = await openLabelled('percent', { createDiagram, gotoDashboardPage, readProvisionedDataSource });
  await tap(page, label(panel, ISP_A, 'a2b'));
  const dialog = panel.getByRole('dialog');
  await expect(dialog).toContainText('ISP A pppoe ↔ rtr-a wan1');
});

test('the card that a label opens shows the percent of the link capacity', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
  page,
}) => {
  const { panel } = await openLabelled('percent', { createDiagram, gotoDashboardPage, readProvisionedDataSource });
  await tap(page, label(panel, ISP_A, 'a2b'));
  await expect(panel.getByRole('dialog')).toContainText(/41(\.\d)? Mb\/s · 41%/);
});

test('a dashboard refresh keeps every label element and its transform', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
  page,
  selectors,
}) => {
  const { panel, dashboardPage } = await openLabelled('percent', {
    createDiagram,
    gotoDashboardPage,
    readProvisionedDataSource,
  });
  const read = () =>
    labelsOf(panel).evaluateAll((els) =>
      els.map((el) => [
        el.getAttribute('data-dmap-cell'),
        el.getAttribute('data-dmap-half'),
        el.getAttribute('transform'),
        el.getAttribute('data-dmap-placed-at'),
      ])
    );
  const before = await read();
  expect(before.length).toBeGreaterThan(4);
  await refreshAndSettle(page, dashboardPage.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await expect(label(panel, ISP_A, 'a2b')).toHaveText('41%');
  expect(await read()).toEqual(before);
});

test('the provisioned demo dashboard has no label: the classes disable labels', async ({ gotoDashboardPage }) => {
  const dashboardPage = await gotoDashboardPage({ uid: 'drawiomap-demo' });
  const panel = (await dashboardPage.getPanelByTitle('demo-lab L3')).locator;
  await expect(panel.locator(`polyline.dmap-half[data-dmap-cell="${ISP_A}"]`)).toHaveCount(2);
  await expect(labelsOf(panel)).toHaveCount(0);
  await expect(layerOf(panel)).toHaveCount(0);
});

test.describe('phone', () => {
  // Chromium with the Pixel 5 viewport, touch and no hover.
  const { defaultBrowserType: _chromium, ...pixel } = devices['Pixel 5'];
  test.use(pixel);
  test.skip(({ browserName }) => browserName !== 'chromium', 'CDP touch events need Chromium');

  test('in Fit the layer is hidden on the first frame; a pinch to 5× shows it', async ({
    page,
    createDiagram,
    gotoDashboardPage,
    readProvisionedDataSource,
  }) => {
    const { panel } = await openLabelled(
      'percent',
      { createDiagram, gotoDashboardPage, readProvisionedDataSource },
      { height: 14 }
    );
    const layer = layerOf(panel);
    await expect(layer).toHaveAttribute('visibility', 'hidden');
    // a pinch on the WAN link, so the zoomed view holds its labels
    const { x: cx, y: cy } = await pointOnHalf(
      panel.locator(`polyline.dmap-half[data-dmap-half="a2b"][data-dmap-cell="${ISP_A}"]`)
    );
    await touch(
      page,
      [
        { x: cx - 20, y: cy },
        { x: cx + 20, y: cy },
      ],
      [
        { x: cx - 100, y: cy },
        { x: cx + 100, y: cy },
      ]
    );
    await expect(layer).not.toHaveAttribute('visibility', 'hidden');
    await expect(label(panel, ISP_A, 'a2b')).toBeVisible();
    if (SHOTS) {
      await panel.screenshot({ path: `${SHOTS}/link-labels-phone-zoomed.png` });
    }
  });

  test('a minimum scale of 1.3 shows the labels at load', async ({
    createDiagram,
    gotoDashboardPage,
    readProvisionedDataSource,
  }) => {
    const { panel } = await openLabelled(
      'percent',
      { createDiagram, gotoDashboardPage, readProvisionedDataSource },
      {
        height: 14,
        zoom: { mode: 'fit', wheel: true, pan: true, minScale: 1.3 },
      }
    );
    await expect(layerOf(panel)).not.toHaveAttribute('visibility', 'hidden');
    await expect(label(panel, ISP_A, 'a2b')).toBeVisible();
  });
});

test('an HTML edge label (a 100% foreignObject) does not drop the labels and no label stands on its text', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
}) => {
  const prom = await readProvisionedDataSource({ fileName: 'victoriametrics.yaml' });
  const datasource = { uid: prom.uid, type: prom.type };
  const legacySvg = withDemoBindings(fs.readFileSync('fixtures/demo/svg/legacy-html-labels.svg', 'utf8'));
  const uid = await createDiagram(demoL3Config('percent'), {
    panels: [{ config: demoL3Config('percent'), svg: legacySvg, title: 'labels html' }],
    targets: demoTargets(datasource),
    fieldConfig,
    height: 18,
    zoom: { mode: 'fit', wheel: true, pan: true },
  });
  const dashboardPage = await gotoDashboardPage({ uid });
  const panel = (await dashboardPage.getPanelByTitle('labels html')).locator;
  await placedWithValue(label(panel, ISP_A, 'a2b'));
  // the sheet has HTML labels in 100% x 100% foreignObjects, and the labels are not all dropped
  expect(await panel.locator('foreignObject[width="100%"]').count()).toBeGreaterThan(0);
  const placed = await boxes(labelsOf(panel).locator('visible=true'));
  const total = await labelsOf(panel).count();
  const dropped = Number(await layerOf(panel).getAttribute('data-dmap-labels-dropped'));
  expect(total, `dropped ${dropped}`).toBeGreaterThan(0);
  // the same sheet with plain labels places all six halves (the offline LTE link has no binding)
  expect(total).toBe(6);
  expect(dropped).toBe(0);
  expect(placed.length).toBe(6);
  // none sits on the text of an HTML label (the innermost text blocks of the foreignObjects)
  const texts = await boxes(panel.locator('foreignObject div:not(:has(div))'));
  expect(texts.length).toBeGreaterThan(0);
  for (const box of placed) {
    for (const text of texts) {
      expect(intersects(box, text), JSON.stringify({ box, text })).toBe(false);
    }
  }
});

test('a half that the text of its link blocks moves beside it; the other half stays on its stroke', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
}) => {
  const prom = await readProvisionedDataSource({ fileName: 'victoriametrics.yaml' });
  const datasource = { uid: prom.uid, type: prom.type };
  // edge-ab as a straight link of 120 units in the empty middle of the sheet, split at x = 200; its text "10G" stands
  // on the stroke of the b2a half (x 200 .. 260), so b2a has no spot on its stroke or at the near gap beside it
  const textSvg = handSvg
    .replace('M 120 30 L 220 30 L 220 60 L 320 60', 'M 140 110 L 260 110')
    .replace('translate(220.5,50)', 'translate(230,114)');
  expect(textSvg).not.toBe(handSvg);
  const uid = await createDiagram(handDrawnLabels('percent'), {
    panels: [{ config: handDrawnLabels('percent'), svg: textSvg, title: 'labels text' }],
    targets: demoTargets(datasource),
    fieldConfig,
    height: 12,
    options: { linkWidth: { min: 2, max: 10 } },
  });
  const dashboardPage = await gotoDashboardPage({ uid });
  const panel = (await dashboardPage.getPanelByTitle('labels text')).locator;
  for (const half of ['a2b', 'b2a'] as const) {
    await placedWithValue(label(panel, 'edge-ab', half));
  }
  // a2b is free on its stroke: it stays there, it does not follow b2a away from the link
  await expect(label(panel, 'edge-ab', 'a2b')).toHaveAttribute('data-dmap-side', 'line');
  expect(Number(await label(panel, 'edge-ab', 'a2b').getAttribute('y'))).toBeCloseTo(110, 1);
  await expect(label(panel, 'edge-ab', 'b2a')).toHaveAttribute('data-dmap-side', /^(top|bottom)-wide$/);
  // no label stands on the text of the link
  const placed = await boxes(panel.locator('text.dmap-link-label[data-dmap-cell="edge-ab"]'));
  const text = await boxes(panel.locator('[data-cell-id="lbl-ab"] text'));
  expect(placed).toHaveLength(2);
  expect(text).toHaveLength(1);
  for (const box of placed) {
    expect(intersects(box, text[0]), JSON.stringify({ box, text })).toBe(false);
  }
  if (SHOTS) {
    await panel.screenshot({ path: `${SHOTS}/link-labels-text-on-link.png` });
  }
});

test('a steep backslash link reads bottom to top, like a vertical one (gravity limit 60°)', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
}) => {
  const prom = await readProvisionedDataSource({ fileName: 'victoriametrics.yaml' });
  const datasource = { uid: prom.uid, type: prom.type };
  // edge-ab as a straight run of 126 units that leans down-right by about 72° in the empty middle of the sheet; its
  // text "10G" moves to the empty lower right
  const steepSvg = handSvg
    .replace('M 120 30 L 220 30 L 220 60 L 320 60', 'M 200 20 L 240 140')
    .replace('translate(220.5,50)', 'translate(330,200)');
  expect(steepSvg).not.toBe(handSvg);
  const uid = await createDiagram(handDrawnLabels('percent'), {
    panels: [{ config: handDrawnLabels('percent'), svg: steepSvg, title: 'labels steep' }],
    targets: demoTargets(datasource),
    fieldConfig,
    height: 12,
    options: { linkWidth: { min: 2, max: 10 } },
  });
  const dashboardPage = await gotoDashboardPage({ uid });
  const panel = (await dashboardPage.getPanelByTitle('labels steep')).locator;
  for (const half of ['a2b', 'b2a'] as const) {
    await placedWithValue(label(panel, 'edge-ab', half));
  }
  if (SHOTS) {
    await panel.screenshot({ path: `${SHOTS}/link-labels-steep.png` });
  }
  for (const half of ['a2b', 'b2a'] as const) {
    // atan2(120, 40) = 71.6°, over the limit: the heading is 71.6° − 180° = −108.4°, not +71.6°
    const turn = (await label(panel, 'edge-ab', half).getAttribute('transform')) ?? '';
    expect(Number(/^rotate\((-?[\d.]+)/.exec(turn)?.[1])).toBeCloseTo(-108.4, 0);
  }
});

test('a link too short for a spot beside its stroke keeps both labels beside the wings of its drawn heads', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
}) => {
  const prom = await readProvisionedDataSource({ fileName: 'victoriametrics.yaml' });
  const datasource = { uid: prom.uid, type: prom.type };
  // edge-ab of the hand-drawn diagram as a straight link of 36 units in the empty middle of the sheet
  const shortSvg = handSvg.replace('M 120 30 L 220 30 L 220 60 L 320 60', 'M 200 110 L 236 110');
  expect(shortSvg).not.toBe(handSvg);
  const config = handDrawnLabels('percent');
  config.classes['hand-links'].arrow = 'triangle';
  const uid = await createDiagram(config, {
    panels: [{ config, svg: shortSvg, title: 'labels short' }],
    targets: demoTargets(datasource),
    fieldConfig,
    height: 12,
    options: { linkWidth: { min: 2, max: 10 } },
  });
  const dashboardPage = await gotoDashboardPage({ uid });
  const panel = (await dashboardPage.getPanelByTitle('labels short')).locator;
  for (const half of ['a2b', 'b2a'] as const) {
    await placedWithValue(label(panel, 'edge-ab', half));
  }
  for (const half of ['a2b', 'b2a'] as const) {
    await expect(label(panel, 'edge-ab', half)).toHaveAttribute('data-dmap-side', /^(top|bottom)-head$/);
    // near the link: the text stands the wide gap (4) beyond the wing of the head of its half as it is drawn, plus half
    // the box height (6.625: the 11.25-unit text of font size 9 and the halo 1), not beyond the widest head (root
    // units; the link is horizontal at y = 110)
    const base = await panel
      .locator(`polygon.dmap-arrow[data-dmap-cell="edge-ab"][data-dmap-half="${half}"]`)
      .evaluate((el) => {
        const [, left, right] = (el.getAttribute('points') ?? '').split(' ').map((p) => p.split(',').map(Number));
        return Math.hypot(left[0] - right[0], left[1] - right[1]);
      });
    const y = Number(await label(panel, 'edge-ab', half).getAttribute('y'));
    expect(Math.abs(y - 110)).toBeCloseTo(4 + base / 2 + 6.625, 1);
  }
  // no label stands on a drawn arrow head of the link (the unit tests pin the reserved heads at linkWidth.max)
  const placed = await boxes(panel.locator('text.dmap-link-label[data-dmap-cell="edge-ab"]'));
  const heads = await boxes(panel.locator('polygon.dmap-arrow[data-dmap-cell="edge-ab"]'));
  expect(placed).toHaveLength(2);
  expect(heads).toHaveLength(2);
  for (const box of placed) {
    for (const head of heads) {
      expect(intersects(box, head), JSON.stringify({ box, head })).toBe(false);
    }
  }
  if (SHOTS) {
    await panel.screenshot({ path: `${SHOTS}/link-labels-short-link.png` });
  }
});

test('a pointer on a value label keeps the hover mark of its link', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
  page,
}) => {
  const { panel } = await openLabelled('percent', { createDiagram, gotoDashboardPage, readProvisionedDataSource });
  const text = label(panel, ISP_A, 'a2b');
  const box = await clientBox(text);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  await expect(panel.getByRole('tooltip')).toBeVisible();
  const mark = panel.locator(`[data-cell-id="${ISP_A}"] g.dmap-overlay.dmap-near`);
  await expect(mark).toHaveCount(1);
  await expect(panel.locator('[data-cell-id] g.dmap-overlay.dmap-near')).toHaveCount(1);
  // the rest of the diagram dims under one scrim; the link and its value labels are copied above it
  await expect(panel.locator('svg.dmap-link-focus')).toHaveCount(1);
  const layer = panel.locator('g.dmap-link-focus-layer');
  await expect(layer).toHaveCSS('display', 'inline');
  await expect(layer.locator('rect.dmap-link-focus-scrim')).toHaveCSS('fill-opacity', '0.75');
  await expect(layer.locator('text', { hasText: '41%' })).toHaveCount(1);
  // the copies take no pointer: the label under the pointer is the real one, and more moves on it keep the focus
  const hit = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x, y)?.getAttribute('data-dmap-cell'),
    [box.x + box.width / 2, box.y + box.height / 2]
  );
  expect(hit).toBe(ISP_A);
  for (const dy of [-2, 2, 0]) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + dy);
  }
  await expect(panel.locator('svg.dmap-link-focus')).toHaveCount(1);
  await expect(panel.getByRole('tooltip')).toBeVisible();
  if (SHOTS) {
    await page.addStyleTag({ content: '[data-testid="dmap-card"] { visibility: hidden !important; }' });
    await page.screenshot({
      path: `${SHOTS}/link-mark-label.png`,
      clip: { x: Math.max(0, box.x - 160), y: Math.max(0, box.y - 100), width: 320, height: 200 },
    });
    // the light theme: the mark is the primary blue
    await page.goto(`${page.url()}${page.url().includes('?') ? '&' : '?'}theme=light`);
    const lightText = label(panel, ISP_A, 'a2b');
    await placedWithValue(lightText);
    const light = await clientBox(lightText);
    await page.mouse.move(light.x + light.width / 2, light.y + light.height / 2, { steps: 3 });
    await expect(mark).toHaveCount(1);
    await page.addStyleTag({ content: '[data-testid="dmap-card"] { visibility: hidden !important; }' });
    await page.screenshot({
      path: `${SHOTS}/link-mark-label-light.png`,
      clip: { x: Math.max(0, light.x - 160), y: Math.max(0, light.y - 100), width: 320, height: 200 },
    });
  }
});

test('a pointer on a node dims the rest: the node, its links and their other ends stay bright', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
  page,
}) => {
  const { panel } = await openLabelled('percent', { createDiagram, gotoDashboardPage, readProvisionedDataSource });
  const node = panel.locator('[data-cell-id="pg-node~isp-a"]');
  const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 4, { steps: 3 });
  await expect(panel.getByRole('tooltip')).toBeVisible();
  await expect(panel.locator('svg.dmap-link-focus')).toHaveCount(1);
  // a node has no near-link class; the value labels of its link are copied above the scrim
  await expect(panel.locator('[data-cell-id] g.dmap-overlay.dmap-near')).toHaveCount(0);
  const layer = panel.locator('g.dmap-link-focus-layer');
  await expect(layer.locator('text', { hasText: '41%' })).toHaveCount(1);
  if (SHOTS) {
    await page.addStyleTag({ content: '[data-testid="dmap-card"] { visibility: hidden !important; }' });
    await page.screenshot({
      path: `${SHOTS}/node-focus.png`,
      clip: { x: Math.max(0, box.x - 200), y: Math.max(0, box.y - 260), width: 520, height: 360 },
    });
  }
  await page.mouse.move(1, 1);
  await expect(panel.locator('svg.dmap-link-focus')).toHaveCount(0);
});

for (const [name, linkWidth, slow, fast] of [
  [
    'automatic: the log scale of the panel speeds, 100M at min and 1G at max',
    { min: 1.5, max: 5.5, mode: 'capacity' },
    '1.5',
    '5.5',
  ],
  [
    'manual tiers: 100M is 2.5 and 1G is 4',
    {
      min: 1.5,
      max: 10,
      mode: 'capacity',
      tiers: [
        { min: 0, width: 1.5 },
        { min: 1e8, width: 2.5 },
        { min: 1e9, width: 4 },
      ],
    },
    '2.5',
    '4',
  ],
] as const) {
  test(`Link speed width, ${name}; the legend has a Link speed block`, async ({
    createDiagram,
    gotoDashboardPage,
    readProvisionedDataSource,
  }) => {
    // ISP B gets a 1G port; ISP A keeps its 100M
    const svg = demoSvg.replace(
      /(data-cell-id="pg-port~isp-b~pppoe~1"[^>]*?)data-meta-cap="100M"/,
      '$1data-meta-cap="1G"'
    );
    expect(svg).not.toBe(demoSvg);
    const { panel } = await openLabelled(
      'percent',
      { createDiagram, gotoDashboardPage, readProvisionedDataSource },
      { svg, options: { linkWidth } }
    );
    const half = (cell: string) => panel.locator(`[data-cell-id="${cell}"] polyline.dmap-half[data-dmap-half="a2b"]`);
    await expect(half(ISP_A)).toHaveAttribute('stroke-width', slow);
    const ispB = await panel.locator('[data-cell-id^="pg-link~isp-b:pppoe"]').first().getAttribute('data-cell-id');
    await expect(half(ispB!)).toHaveAttribute('stroke-width', fast);
    const legend = panel.getByTestId('dmap-legend');
    await legend.getByRole('button', { name: 'Legend' }).click();
    const speed = legend.getByRole('group', { name: 'Link speed', exact: true });
    await expect(speed.getByTestId('dmap-legend-entry')).toHaveText(['100M', '1G']);
    if (SHOTS) {
      await panel.screenshot({ path: `${SHOTS}/link-speed-${slow}.png` });
    }
  });
}

test('Hover focus saved as false (Off): a hovered link opens its card and nothing dims without Shift', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
  page,
}) => {
  const { panel } = await openLabelled(
    'percent',
    { createDiagram, gotoDashboardPage, readProvisionedDataSource },
    { options: { hover: { kinds: ['node', 'link', 'port', 'other'], focus: false } } }
  );
  const box = await clientBox(label(panel, ISP_A, 'a2b'));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  await expect(panel.getByRole('tooltip')).toBeVisible();
  // no focus is drawn while Shift is up
  await expect(panel.locator('svg.dmap-link-focus')).toHaveCount(0);
});

test('Shift over a hover card hides the card and keeps the focus', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
  page,
}) => {
  const { panel } = await openLabelled('percent', { createDiagram, gotoDashboardPage, readProvisionedDataSource });
  const box = await clientBox(label(panel, ISP_A, 'a2b'));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  await expect(panel.getByRole('tooltip')).toBeVisible();
  const layer = panel.locator('g.dmap-link-focus-layer');
  await expect(layer).toHaveCSS('display', 'inline');
  await page.keyboard.down('Shift');
  await expect(panel.getByRole('tooltip')).toHaveCount(0);
  await expect(layer).toHaveCSS('display', 'inline');
  await page.keyboard.up('Shift');
  await expect(panel.getByRole('tooltip')).toBeVisible();
  await expect(layer).toHaveCSS('display', 'inline');
});

test('Shift with no hover turns the focus off for the map; the hover card shows', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
  page,
}) => {
  const { panel } = await openLabelled('percent', { createDiagram, gotoDashboardPage, readProvisionedDataSource });
  const box = await clientBox(label(panel, ISP_A, 'a2b'));
  await page.mouse.move(0, 0);
  await expect(panel.getByRole('tooltip')).toHaveCount(0);
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  await expect(panel.getByRole('tooltip')).toBeVisible();
  const layer = panel.locator('g.dmap-link-focus-layer');
  await expect(layer).toHaveCSS('display', 'none');
  await page.keyboard.up('Shift');
  await expect(layer).toHaveCSS('display', 'inline');
  await expect(panel.getByRole('tooltip')).toBeVisible();
});

test('Hover focus Off: the focus shows only while Shift is down; the card stays', async ({
  createDiagram,
  gotoDashboardPage,
  readProvisionedDataSource,
  page,
}) => {
  const { panel } = await openLabelled(
    'percent',
    { createDiagram, gotoDashboardPage, readProvisionedDataSource },
    { options: { hover: { kinds: ['node', 'link', 'port', 'other'], focus: 'off' } } }
  );
  const box = await clientBox(label(panel, ISP_A, 'a2b'));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  await expect(panel.getByRole('tooltip')).toBeVisible();
  // Shift up: no focus is drawn; Shift down draws it for the hovered link, Shift up clears it
  const focused = panel.locator('svg.dmap-link-focus');
  await expect(focused).toHaveCount(0);
  await page.keyboard.down('Shift');
  await expect(panel.locator('g.dmap-link-focus-layer')).toHaveCSS('display', 'inline');
  await expect(panel.getByRole('tooltip')).toBeVisible();
  await page.keyboard.up('Shift');
  await expect(focused).toHaveCount(0);
  await expect(panel.locator('g.dmap-link-focus-layer')).toHaveCSS('display', 'none');
});
