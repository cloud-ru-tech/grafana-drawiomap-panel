import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTheme } from '@grafana/data';
import type { CellPatch, PatchMap } from '../types';
import { okHalf } from '../binding/halfTestKit';
import { buildCellIndex } from './svgStage';
import { stagePainter } from './paintStage';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">
  <g data-cell-id="n1"><g><rect x="0" y="80" width="40" height="40"/></g></g>
  <g data-cell-id="e1"><g><path d="M 40 100 L 360 100" fill="none" stroke="#333" pointer-events="stroke"/></g></g>
  <g data-cell-id="n2"><g><rect x="360" y="80" width="40" height="40"/></g></g>
</svg>`;
const half = okHalf({ width: 4, label: '41 Mb/s · 41% of 100 Mb/s', percent: 41, percentDisplay: '41%' });
const patches: PatchMap = new Map<string, CellPatch>([
  [
    'n1',
    {
      cellId: 'n1',
      urls: [],
      text: { status: 'ok', text: '41 Mb/s', value: 41e6, display: { text: '41', suffix: ' Mb/s', numeric: 41e6 } },
    },
  ],
  ['e1', { cellId: 'e1', urls: [], link: { a2b: half, b2a: half, labelMode: 'percent' } }],
]);
const opts = { theme: createTheme(), osDark: false, linkWidth: { min: 2, max: 10 } };

function build() {
  const host = document.createElement('div');
  host.innerHTML = SVG;
  document.body.appendChild(host);
  const root = host.querySelector('svg') as SVGSVGElement;
  // jsdom has no layout: a root of no size hides the label layer
  root.getBoundingClientRect = () => ({ width: 400, height: 200 }) as DOMRect;
  return { root, index: buildCellIndex(root) };
}

describe('stagePainter', () => {
  afterEach(() => {
    Reflect.deleteProperty(document, 'fonts');
  });

  it('applies the patches, draws the overlay and puts the value labels above it', () => {
    const { root, index } = build();
    stagePainter(root, index).paint(patches, opts);
    expect(index.get('n1')!.group.getAttribute('data-dmap-status')).toBe('ok');
    expect(root.querySelectorAll('g.dmap-overlay polyline.dmap-half')).toHaveLength(2);
    expect(root.querySelectorAll('text.dmap-link-label')).toHaveLength(2);
    expect(root.lastElementChild?.classList.contains('dmap-link-labels')).toBe(true);
    // the labels come after the overlay: their cut reaches the halves of the overlay (a gap in the dash pattern)
    root
      .querySelectorAll('g.dmap-overlay > polyline.dmap-half')
      .forEach((el) => expect(el.getAttribute('stroke-dasharray')).toMatch(/^[\d.]+ [\d.]+ /));
    expect(root.querySelector('mask, [mask]')).toBeNull();
    stagePainter(root, index).dispose();
  });

  it('is one painter per root: the same patches again change no cell, overlay or label', () => {
    const { root, index } = build();
    stagePainter(root, index).paint(patches, opts);
    const observer = new MutationObserver(() => {});
    observer.observe(root, { subtree: true, attributes: true, childList: true, characterData: true });
    stagePainter(root, index).paint(patches, opts);
    // only the counters of the label layer are written again, with the same values
    const records = observer
      .takeRecords()
      .map((r) => `${(r.target as Element).getAttribute('class')} ${r.attributeName}`);
    expect(records).toEqual(['dmap-link-labels data-dmap-labels-placed', 'dmap-link-labels data-dmap-labels-dropped']);
    observer.disconnect();
    stagePainter(root, index).dispose();
  });

  it('forgets the applied state on dispose: the next painter of the root writes the cells again', () => {
    const { root, index } = build();
    const painter = stagePainter(root, index);
    painter.paint(patches, opts);
    painter.dispose();
    const observer = new MutationObserver(() => {});
    observer.observe(index.get('n1')!.group, { attributes: true });
    const next = stagePainter(root, index);
    expect(next).not.toBe(painter);
    next.paint(patches, opts);
    expect(observer.takeRecords().length).toBeGreaterThan(0);
    observer.disconnect();
    next.dispose();
  });

  it('makes only the interactive cells buttons; without the set every patched cell is one', () => {
    const marked = build();
    stagePainter(marked.root, marked.index).paint(patches, { ...opts, interactive: new Set(['e1']) });
    expect(marked.index.get('n1')!.group.getAttribute('role')).toBeNull();
    expect(marked.index.get('e1')!.group.getAttribute('role')).toBe('button');
    const all = build();
    stagePainter(all.root, all.index).paint(patches, opts);
    expect(all.index.get('n1')!.group.getAttribute('role')).toBe('button');
    stagePainter(marked.root, marked.index).dispose();
    stagePainter(all.root, all.index).dispose();
  });

  it('hides the value labels when the view makes a glyph too small, and shows them again', () => {
    const { root, index } = build();
    const painter = stagePainter(root, index);
    painter.paint(patches, opts);
    const layer = root.querySelector('g.dmap-link-labels')!;
    painter.viewChanged({ width: 40, height: 20 });
    expect(layer.getAttribute('visibility')).toBe('hidden');
    painter.viewChanged({ width: 400, height: 200 });
    expect(layer.getAttribute('visibility')).toBeNull();
    painter.dispose();
  });

  it('watches the web fonts from connect until dispose; a painter that only lays out watches none', () => {
    const fonts = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    Object.defineProperty(document, 'fonts', { value: fonts, configurable: true });
    const { root, index } = build();
    const painter = stagePainter(root, index);
    painter.viewChanged({ width: 400, height: 200 });
    expect(fonts.addEventListener).not.toHaveBeenCalled();
    painter.connect();
    // a second call for the root gets the same painter; a second connect starts no second watch
    expect(stagePainter(root, index)).toBe(painter);
    stagePainter(root, index).connect();
    expect(fonts.addEventListener).toHaveBeenCalledTimes(1);
    painter.dispose();
    expect(fonts.removeEventListener).toHaveBeenCalledWith('loadingdone', fonts.addEventListener.mock.calls[0][1]);
  });
});
