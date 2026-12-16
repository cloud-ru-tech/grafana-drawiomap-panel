import type { BindingConfig } from '../src/config/v4';
import { expect, test, testdataTarget, type FieldConfig } from './authoring-fixtures';

// Issue 37: one query returns ONE frame with one time column and one numeric field for each device. All fields are
// named `Value` and differ by the `device` label. Each cell reads the field of its own key, with no transformation.
const COUNT = 3;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="330" height="80" viewBox="0 0 330 80">
  <g data-cell-id="0" data-meta-pg-schema="1">${Array.from(
    { length: COUNT },
    (_, i) =>
      `<g data-cell-id="device-${i}" data-meta-pg-id="device-${i}" data-meta-pg-kind="node" data-meta-pg-schema="1" data-meta-bind="devices" data-meta-key="device-${i}" transform="translate(${i * 110} 10)"><rect width="80" height="50" fill="#d5e8d4" stroke="#82b366"/><text x="8" y="30">Device ${i}</text></g>`
  ).join('')}</g>
</svg>`;

const config: BindingConfig = {
  version: 4,
  freshness: '1h',
  classes: { devices: { match: { key: 'device' }, status: 'health' } },
  overrides: {},
};
/** Green below 80, red at 80 or above. */
const fieldConfig: FieldConfig = {
  defaults: {
    color: { mode: 'thresholds' },
    thresholds: {
      mode: 'absolute',
      steps: [
        { color: 'green', value: null },
        { color: 'red', value: 80 },
      ],
    },
  },
  overrides: [],
};
const targets = [testdataTarget('health', { scenarioId: 'random_walk' })];

type Frame = { schema: Record<string, unknown>; data: { values: number[][] } };

/** The one wide frame of the issue: a time column and three fields named Value, each with its own device label. */
function wideFrame(time: number, values: number[]): Frame {
  return {
    schema: {
      refId: 'health',
      fields: [
        { name: 'time', type: 'time', typeInfo: { frame: 'time.Time' } },
        ...values.map((_, i) => ({
          name: 'Value',
          type: 'number',
          typeInfo: { frame: 'float64' },
          labels: { device: `device-${i}` },
        })),
      ],
    },
    data: { values: [[time], ...values.map((v) => [v])] },
  };
}

test('a wide frame gives every cell its own series, through a refresh', async ({
  page,
  createDiagram,
  gotoDashboardPage,
  selectors,
}, testInfo) => {
  // The route takes the real response and replaces the frames of the query `health`. The values of the next response
  // are set before each refresh.
  let next = { time: Date.now(), values: [1, 100, 1] };
  await page.route('**/api/ds/query*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.results.health.frames = [wideFrame(next.time, next.values)];
    await route.fulfill({ response, json: body });
  });
  const uid = await createDiagram(config, { svg, targets, fieldConfig });
  const dashboard = await gotoDashboardPage({ uid });
  const panel = page.getByTestId('dmap-panel');
  await expect(panel).toHaveAttribute('data-dmap-patched', String(COUNT));
  const cell = (i: number) => panel.locator(`[data-cell-id="device-${i}"]`);
  const expectStatuses = async (expected: string[]) => {
    for (let i = 0; i < COUNT; i++) {
      // 'missing' is the status of a cell with no data: every cell must have data
      await expect(cell(i)).toHaveAttribute('data-dmap-status', expected[i]);
      await expect(cell(i)).not.toHaveAttribute('data-dmap-reason', /No data/);
    }
  };
  // the issue showed the old text of the removed report kind "many-fields"
  const noManyFields = async () => {
    await expect(page.getByText(/extra number columns|first number column/)).toHaveCount(0);
    const icon = panel.getByTestId('dmap-problem-icon');
    await icon.hover();
    await expect(page.getByTestId('dmap-problem-tooltip')).not.toContainText(/number column/);
    await page.mouse.move(1, 1);
  };
  const shoot = async (name: string) => {
    // A review aid, as in tests/visual-regions.spec.ts.
    if (!process.env.DMAP_SCREENSHOTS) {
      return;
    }
    const screenshot = testInfo.outputPath(`${name}.png`);
    await panel.screenshot({ path: screenshot });
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' });
  };

  await test.step('first cycle: values 1, 100, 1 make only the second cell critical', async () => {
    await expectStatuses(['normal', 'critical', 'normal']);
    // one problem: the critical cell, and nothing else
    await expect(panel).toHaveAttribute('data-dmap-problems', '1');
    await noManyFields();
    await shoot('cycle1');
  });

  await test.step('second cycle: a newer frame with 1, 1, 100 moves the critical status to the third cell', async () => {
    next = { time: Date.now(), values: [1, 1, 100] };
    const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/api/ds/query'));
    await dashboard.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2).click();
    await refreshed;
    await expectStatuses(['normal', 'normal', 'critical']);
    await expect(panel).toHaveAttribute('data-dmap-problems', '1');
    await noManyFields();
    await shoot('cycle2');
  });
});
