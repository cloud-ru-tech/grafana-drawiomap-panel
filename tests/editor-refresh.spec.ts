import type { Locator, Page } from '@playwright/test';
import { refreshAndSettle } from './authoring-controls';
import { expect, test } from './authoring-fixtures';

// A dashboard refresh while the draw.io editor is open must not touch the editor: it keeps the same frame, the same
// srcdoc document and the same channel. The panel behind the modal gets the new data. The split editor has its own
// refresh check in tests/refresh.spec.ts ("popup open").
/** Two dashboard refreshes, each one over when every query that it sent has an answer. */
async function refreshTwice(page: Page, refresh: Locator) {
  for (let i = 0; i < 2; i++) {
    await refreshAndSettle(page, refresh);
  }
}

test('the Diagram option editor keeps working through two dashboard refreshes', async ({
  gotoPanelEditPage,
  page,
  config,
  createDiagram,
  selectors,
}) => {
  const uid = await createDiagram(config);
  const panelEditPage = await gotoPanelEditPage({ dashboard: { uid }, id: '1' });
  await panelEditPage.getCustomOptions('Diagram').expand();
  await page.getByTestId('dmap-open-editor').click();
  const modal = page.getByTestId('dmap-editor-modal');
  await expect(modal).toHaveAttribute('data-dmap-editor-phase', 'loaded', { timeout: 60_000 });
  const frameEl = page.getByTestId('dmap-editor-frame');
  const srcdoc = await frameEl.getAttribute('srcdoc');
  // A mark on the element: a new frame element would not have it.
  await frameEl.evaluate((el) => el.setAttribute('data-dmap-test-mark', 'before-refresh'));

  // The modal covers the time picker, so dispatch the click on the Refresh button directly.
  const refresh = panelEditPage.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2);
  await refreshTwice(page, refresh);

  await expect(frameEl).toHaveAttribute('data-dmap-test-mark', 'before-refresh');
  expect(await frameEl.getAttribute('srcdoc')).toBe(srcdoc);
  await expect(modal).toHaveAttribute('data-dmap-editor-phase', 'loaded');
  // The editor still responds, and Save still updates the panel.
  const frame = page.frameLocator('[data-testid="dmap-editor-frame"]');
  await frame.locator('.geSidebar .geItem').first().click({ timeout: 10_000 });
  const stage = page.getByTestId('dmap-panel');
  const previousHash = await stage.getAttribute('data-dmap-hash');
  await frame.getByTitle(/^Save \(/).dispatchEvent('click');
  await expect(stage).not.toHaveAttribute('data-dmap-hash', previousHash!);
});
