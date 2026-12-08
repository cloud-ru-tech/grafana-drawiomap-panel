import type { Locator, Page } from '@playwright/test';
import type { BindingConfig } from '../src/config/v4';
import {
  codeBox,
  codeText,
  openSplitEditor,
  pointOnHalf,
  popupStage,
  replaceCode,
  splitDialog,
} from './authoring-controls';
import { expect, observeQueries, promTarget, quietNetwork, test, testdataTarget } from './authoring-fixtures';

// Three fictional devices. Each device has its own health series; the class `devices` reads them by the key.
const COUNT = 3;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="330" height="80" viewBox="0 0 330 80">
  <g data-cell-id="0" data-meta-pg-schema="1">${Array.from(
    { length: COUNT },
    (_, i) =>
      `<g data-cell-id="device-${i}" data-meta-pg-id="device-${i}" data-meta-pg-kind="node" data-meta-pg-schema="1" data-meta-bind="devices" data-meta-key="device-${i}" transform="translate(${i * 110} 10)"><rect width="80" height="50" fill="#d5e8d4" stroke="#82b366"/><text x="8" y="30">Device ${i}</text></g>`
  ).join('')}</g>
</svg>`;

const statusConfig: BindingConfig = {
  version: 4,
  freshness: '3x',
  classes: { devices: { match: { key: 'device' }, status: 'health' } },
  overrides: {},
};
/** Eager panel targets: the panel query runner keeps the last series while it loads. */
const targets = [
  promTarget(
    'health',
    Array.from({ length: COUNT }, (_, i) => `label_replace(vector(1), "device", "device-${i}", "", "")`).join(' or '),
    { range: true }
  ),
];

/** Hold every /api/ds/query request until release() runs. A fixed delay is slower and can end before the assertions. */
async function holdQueries(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { held: 0, release };
  await page.route('**/api/ds/query*', async (route) => {
    state.held++;
    await gate;
    await route.continue().catch(() => {}); // The page can cancel the request.
  });
  return state;
}

// The panel queries only: P1 has no queries of its own (spec 6.5). Grafana renders a panel with eager targets only
// after their first result, so the panel has no first-load state of its own.
test.describe('panel queries', () => {
  let uid: string;
  test.beforeEach(async ({ request }, testInfo) => {
    uid = `refresh-panel-${testInfo.workerIndex}-${Date.now()}`;
    const response = await request.post('/api/dashboards/db', {
      data: {
        dashboard: {
          uid,
          title: uid,
          schemaVersion: 39,
          editable: true,
          time: { from: 'now-1h', to: 'now' },
          panels: [
            {
              id: 1,
              title: 'Sanitized refresh',
              type: 'cloudru-drawiomap-panel',
              gridPos: { x: 0, y: 0, w: 24, h: 12 },
              targets,
              fieldConfig: { defaults: {}, overrides: [] },
              options: {
                config: statusConfig,
                diagram: { svg, hash: uid },
                zoom: { mode: 'fit', wheel: true, pan: true },
              },
            },
          ],
        },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  });
  test.afterEach(async ({ request }) => {
    await request.delete(`/api/dashboards/uid/${uid}`);
  });

  test('refresh keeps the last data: no missing marker, no problem icon, no layout shift', async ({
    page,
    gotoDashboardPage,
    selectors,
  }) => {
    const dashboard = await gotoDashboardPage({ uid });
    const panel = page.getByTestId('dmap-panel');
    const devices = panel.locator('[data-cell-id^="device-"]');
    await expect(panel.locator('[data-cell-id^="device-"][data-dmap-status="normal"]')).toHaveCount(COUNT);
    const icon = panel.getByTestId('dmap-problem-icon');
    await expect(icon).toHaveCount(0);
    const stage = panel.getByTestId('dmap-stage').locator('svg').first();
    const before = await stage.boundingBox();

    const held = await holdQueries(page);
    try {
      await dashboard.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2).click();
      await expect.poll(() => held.held).toBeGreaterThan(0);
      // Sample the panel while the responses are pending.
      const samples: Array<{ missing: number; icons: number; box: unknown }> = [];
      // A fixed number of samples: a time window gives too few of them on a loaded machine.
      while (samples.length < 10) {
        samples.push({
          missing: await devices.and(panel.locator('[data-dmap-status="missing"]')).count(),
          icons: await icon.count(),
          box: await stage.boundingBox(),
        });
        await page.waitForTimeout(50);
      }
      expect(samples.filter((s) => s.missing || s.icons)).toEqual([]);
      expect(samples.filter((s) => JSON.stringify(s.box) !== JSON.stringify(before))).toEqual([]);
    } finally {
      held.release();
    }
    await expect(panel.locator('[data-cell-id^="device-"][data-dmap-status="normal"]')).toHaveCount(COUNT);
  });

  test('refresh keeps settled non-empty cells normal and settled empty-query status and problem count unchanged', async ({
    page,
    createDiagram,
    gotoDashboardPage,
    selectors,
  }) => {
    const mixedSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="440" height="80" viewBox="0 0 440 80">
      <g data-cell-id="0" data-meta-pg-schema="1">${Array.from(
        { length: COUNT },
        (_, i) =>
          `<g data-cell-id="device-${i}" data-meta-pg-id="device-${i}" data-meta-pg-kind="node" data-meta-pg-schema="1" data-meta-bind="devices" data-meta-key="device-${i}" transform="translate(${i * 110} 10)"><rect width="80" height="50" fill="#d5e8d4" stroke="#82b366"/><text x="8" y="30">Device ${i}</text></g>`
      ).join(
        ''
      )}<g data-cell-id="missing-0" data-meta-pg-id="missing-0" data-meta-pg-kind="node" data-meta-pg-schema="1" data-meta-bind="absent" data-meta-key="missing-0" transform="translate(${COUNT * 110} 10)"><rect width="80" height="50" fill="#d5e8d4" stroke="#82b366"/><text x="8" y="30">Missing 0</text></g></g>
    </svg>`;
    const mixedConfig: BindingConfig = {
      version: 4,
      freshness: '3x',
      classes: {
        devices: { match: { key: 'device' }, status: 'health' },
        absent: { match: { key: 'device' }, status: 'empty_q', missing: 'down' },
      },
      overrides: {},
    };
    const mixedUid = await createDiagram(mixedConfig, {
      svg: mixedSvg,
      targets: [...targets, promTarget('empty_q', 'absent(vector(1))', { range: true })],
    });
    const dashboard = await gotoDashboardPage({ uid: mixedUid });
    const panel = page.getByTestId('dmap-panel');
    const normalDevices = panel.locator('[data-cell-id^="device-"][data-dmap-status="normal"]');
    const missingCell = panel.locator('[data-cell-id="missing-0"]');
    const icon = panel.getByTestId('dmap-problem-icon');

    await expect(normalDevices).toHaveCount(COUNT);
    await expect(missingCell).toHaveAttribute('data-dmap-status', 'down');
    await expect(missingCell).toHaveAttribute('data-dmap-reason', 'No data');
    await expect(panel).toHaveAttribute('data-dmap-problems', '1');
    await expect(icon).toHaveText('1');

    const held = await holdQueries(page);
    try {
      await dashboard.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2).click();
      await expect.poll(() => held.held).toBeGreaterThan(0);
      // Hold past Grafana's 200 ms Loading delay and sample throughout the pending refresh.
      const samples: Array<{
        normal: number;
        missingStatus: string | null;
        missingReason: string | null;
        problems: string | null;
        iconCount: number;
        iconText: string | null;
      }> = [];
      while (samples.length < 12) {
        samples.push({
          normal: await normalDevices.count(),
          missingStatus: await missingCell.getAttribute('data-dmap-status'),
          missingReason: await missingCell.getAttribute('data-dmap-reason'),
          problems: await panel.getAttribute('data-dmap-problems'),
          iconCount: await icon.count(),
          iconText: (await icon.count()) ? await icon.textContent() : null,
        });
        await page.waitForTimeout(50);
      }
      expect(
        samples.filter(
          (s) =>
            s.normal !== COUNT ||
            s.missingStatus !== 'down' ||
            s.missingReason !== 'No data' ||
            s.problems !== '1' ||
            s.iconCount !== 1 ||
            s.iconText !== '1'
        )
      ).toEqual([]);
    } finally {
      held.release();
    }
    await expect(normalDevices).toHaveCount(COUNT);
    await expect(missingCell).toHaveAttribute('data-dmap-status', 'down');
    await expect(panel).toHaveAttribute('data-dmap-problems', '1');
  });
});

/** The authoring config with a link that reads one random walk in both directions; its card shows the value. */
function walkConfig(config: BindingConfig): BindingConfig {
  return {
    ...config,
    classes: {
      'directional-link': {
        match: { key: 'job', port: 'device' },
        up: 'A',
        down: 'A',
        rows: [{ kind: 'value', label: 'Walk', query: 'A' }],
        // a value label: each new value of the walk changes the picture of both stages (the walk has no capacity, so
        // its colour and width can stay the same)
        linkLabel: 'value',
      },
    },
  };
}
const walkTargets = () => [
  testdataTarget('A', { scenarioId: 'random_walk', seriesCount: 1, labels: 'job=node-rtr-a,device=wan1' }),
];

/** The last value of the walk in each query response, in order: the latest result is the last one. */
function walkValues(page: Page) {
  const values: number[] = [];
  page.on('response', async (response) => {
    if (!new URL(response.url()).pathname.endsWith('/api/ds/query')) {
      return;
    }
    try {
      const body = await response.json();
      const column = body.results?.A?.frames?.[0]?.data?.values?.[1] as number[] | undefined;
      if (column?.length) {
        values.push(column[column.length - 1]);
      }
    } catch {
      // a request that the page cancelled has no body
    }
  });
  return values;
}

/** The last number in the text of a card row: the value of the walk. */
const shownValue = async (row: Locator) =>
  parseFloat(((await row.innerText()).match(/-?\d+(?:\.\d+)?/g) ?? []).at(-1) ?? 'NaN');

// A pinned card is not a hover: a refresh must not close it (CODING_STANDARDS.md, "State and data").
test('a pinned card stays open through a refresh: the last value while the queries load, then the new value', async ({
  page,
  config,
  createDiagram,
  gotoDashboardPage,
  selectors,
}) => {
  const uid = await createDiagram(walkConfig(config), { targets: walkTargets() });
  const values = walkValues(page);
  const dashboard = await gotoDashboardPage({ uid });
  const panel = page.getByTestId('dmap-panel');
  const half = panel.locator('polyline.dmap-half[data-dmap-half="a2b"]').first();
  await expect(half).toBeAttached();
  await expect.poll(() => values.length).toBeGreaterThan(0);
  // A zoom first: the refresh keeps it too.
  const viewBox = () => panel.locator('svg').first().getAttribute('viewBox');
  const fitted = await viewBox();
  const box = (await panel.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -100);
  await expect.poll(viewBox).not.toBe(fitted);
  const zoomed = await viewBox();

  const at = await pointOnHalf(half);
  await page.mouse.click(at.x, at.y);
  const card = panel.getByRole('dialog');
  await expect(card).toHaveAttribute('data-pinned', 'true');
  const row = card.getByTestId('dmap-card-row').first();
  await expect(row).toContainText('Walk');
  // a pinned card stays when the pointer goes
  await page.mouse.move(1, 1);
  await expect(card).toHaveAttribute('data-pinned', 'true');
  const textBefore = await row.innerText();
  const valueBefore = values.at(-1)!;
  // A mark on the card: a card that closes and opens again would not have it.
  await card.evaluate((el) => el.setAttribute('data-dmap-test-mark', 'before-refresh'));
  const answered = values.length;

  const held = await holdQueries(page);
  try {
    // A dispatched click: a pointer click outside the panel is not part of this check.
    await dashboard.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2).dispatchEvent('click');
    await expect.poll(() => held.held).toBeGreaterThan(0);
    // Hold past Grafana's 200 ms Loading delay: the card stays pinned with the last value.
    const samples: Array<{ mark: string | null; pinned: string | null; text: string; viewBox: string | null }> = [];
    while (samples.length < 12) {
      samples.push({
        mark: await card.getAttribute('data-dmap-test-mark'),
        pinned: await card.getAttribute('data-pinned'),
        text: await row.innerText(),
        viewBox: await viewBox(),
      });
      await page.waitForTimeout(50);
    }
    expect(
      samples.filter(
        (s) => s.mark !== 'before-refresh' || s.pinned !== 'true' || s.text !== textBefore || s.viewBox !== zoomed
      )
    ).toEqual([]);
  } finally {
    held.release();
  }
  // Done: the same card, still pinned, shows the new value; the zoom stays.
  await expect.poll(() => values.length).toBeGreaterThan(answered);
  const latest = values.at(-1)!;
  await expect
    .poll(async () => {
      const shown = await shownValue(row);
      return Math.abs(shown - latest) <= Math.abs(shown - valueBefore);
    })
    .toBe(true);
  await expect(card).toHaveAttribute('data-dmap-test-mark', 'before-refresh');
  await expect(card).toHaveAttribute('data-pinned', 'true');
  expect(await viewBox()).toBe(zoomed);
});

// The split editor reads the data of the panel and runs no query (spec 5.1). v4 has no hold of the panel behind the
// popup: a refresh updates the panel and the popup stage, and the draft stays. This is the one Grafana check of the
// split editor through dashboard refreshes; tests/split-editor.spec.ts checks the focus and the Discard question.
test.describe('popup open', () => {
  test('a refresh while the split editor is open runs only the panel query, updates both stages and keeps the draft', async ({
    page,
    config,
    createDiagram,
    gotoPanelEditPage,
    selectors,
  }) => {
    const uid = await createDiagram(walkConfig(config), { targets: walkTargets() });
    const requests = observeQueries(page, uid);
    const values = walkValues(page);
    const panelEditPage = await gotoPanelEditPage({ dashboard: { uid }, id: '1' });
    // Grafana limits the dashboard timer to 5 s (min_refresh_interval), so three timer ticks cost 15 s. The Refresh
    // button runs the same refresh at once. The popup covers it, so dispatch the click on the button directly.
    const refreshButton = panelEditPage.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2);
    const refresh = async () => {
      const answered = values.length;
      await refreshButton.dispatchEvent('click');
      await expect.poll(() => values.length).toBeGreaterThan(answered);
    };
    const panel = page.getByTestId('dmap-panel');
    await expect(panel.locator('polyline.dmap-half').first()).toBeAttached();
    /** The status of the b→a half of the link: the half that the draft reads from another refId. */
    const downStatus = (stage: Locator) =>
      stage.locator('polyline.dmap-half[data-dmap-half="b2a"]').first().getAttribute('data-dmap-status');
    // The first data: the walk has no capacity, so its halves are ok.
    const saved = 'ok';
    await expect.poll(() => downStatus(panel)).toBe(saved);

    const popup = await openSplitEditor(page);
    const lines = codeBox(popup).locator('.view-lines');
    await expect(lines).toContainText('version: 4', { timeout: 30_000 });
    const stage = popupStage(popup);
    await expect(stage.locator('polyline.dmap-half').first()).toBeAttached();
    await expect.poll(() => downStatus(stage)).toBe(saved);
    // A draft: a comment on the first line (the stored form has no comments), and the down direction reads a refId
    // that no target has. The draft binds the popup stage; the panel behind keeps the saved bindings.
    await lines.locator('.view-line').first().click();
    await page.keyboard.press('Home');
    await page.keyboard.type('# draft');
    await page.keyboard.press('Enter');
    await expect(lines.locator('.view-line').first()).toHaveText('# draft');
    await replaceCode(popup, 'down: A', 'down: draft');
    await expect.poll(() => downStatus(stage)).not.toBe(saved);
    const drafted = await downStatus(stage);
    expect(await downStatus(panel)).toBe(saved);
    // Marks on the dialog and the code box: a new dialog or a new code box would not have them. A new Monaco model
    // has a new URI.
    const editor = codeBox(popup);
    const model = await editor.getAttribute('data-uri');
    expect(model).toBeTruthy();
    await popup.evaluate((el) => el.setAttribute('data-dmap-test-mark', 'before-refresh'));
    await editor.evaluate((el) => el.setAttribute('data-dmap-test-mark', 'before-refresh'));

    // Count every change under the panel and under the popup stage: an attribute, a node, a text.
    for (const [name, root] of [
      ['panel', panel],
      ['popup', stage],
    ] as const) {
      await root.evaluate((el, key) => {
        const w = window as unknown as Record<string, number>;
        w[key] = 0;
        new MutationObserver((records) => {
          w[key] += records.length;
        }).observe(el, { attributes: true, childList: true, subtree: true, characterData: true });
      }, `__dmapMutations_${name}`);
    }
    const mutations = (name: 'panel' | 'popup') =>
      page.evaluate((key) => (window as unknown as Record<string, number>)[key], `__dmapMutations_${name}`);
    // Late calls of the query editors and the popup mount end here: the network is quiet for 500 ms.
    await quietNetwork(page);
    const requestsAtOpen = requests.length;
    const valuesAtOpen = values.at(-1)!;
    const panelBefore = await mutations('panel');
    const popupBefore = await mutations('popup');

    // Three dashboard refreshes reach the data source while the popup is open.
    for (let i = 0; i < 3; i++) {
      await refresh();
    }
    // Each refresh sends the panel query and nothing else: the popup sends none.
    expect(requests.slice(requestsAtOpen).map((r) => r.queries.map((q) => q.refId))).toEqual([['A'], ['A'], ['A']]);
    // The panel behind and the popup stage both render the new data.
    await expect.poll(() => mutations('panel'), { timeout: 10_000 }).toBeGreaterThan(panelBefore);
    await expect.poll(() => mutations('popup'), { timeout: 10_000 }).toBeGreaterThan(popupBefore);
    // The draft stays: the same dialog, the same code box and Monaco model, the same text.
    await expect(popup).toHaveAttribute('data-dmap-test-mark', 'before-refresh');
    await expect(editor).toHaveAttribute('data-dmap-test-mark', 'before-refresh');
    await expect(editor).toHaveAttribute('data-uri', model!);
    await expect(lines.locator('.view-line').first()).toHaveText('# draft');
    expect(await codeText(popup)).toContain('down: draft');
    // The panel options did not change, so the popup shows no conflict banner.
    await expect(popup.getByRole('alert').filter({ hasText: 'The saved panel changed' })).toHaveCount(0);
    // The draft still binds the popup stage with the new data; the panel behind keeps the saved bindings.
    expect(await downStatus(stage)).toBe(drafted);
    expect(await downStatus(panel)).toBe(saved);

    // The code box still takes keys, and Apply still updates the panel.
    await lines.locator('.view-line').first().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Backspace');
    await expect(lines.locator('.view-line').first()).toHaveText('# draf');
    await popup.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect.poll(() => downStatus(panel)).toBe(drafted);
    // The draft is clean after Apply: Close closes at once.
    await splitDialog(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(popup).toHaveCount(0);
    // The hover card of the panel shows the latest value, not the one from before the refreshes.
    const at = await pointOnHalf(panel.locator('polyline.dmap-half[data-dmap-half="a2b"]').first());
    await page.mouse.move(at.x, at.y - 40);
    await page.mouse.move(at.x, at.y, { steps: 5 });
    const row = panel.getByRole('tooltip').getByTestId('dmap-card-row').first();
    await expect(row).toContainText('Walk');
    const shown = await shownValue(row);
    const latest = values.slice(-2);
    const nearest = (candidates: number[]) => Math.min(...candidates.map((value) => Math.abs(value - shown)));
    expect(nearest(latest)).toBeLessThan(Math.abs(valuesAtOpen - shown) + 1e-9);
  });
});
