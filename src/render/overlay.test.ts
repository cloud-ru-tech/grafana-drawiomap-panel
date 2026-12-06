import { describe, expect, it } from 'vitest';
import { createTheme } from '@grafana/data';
import { cellMetaFromAttrs } from '../adapter/portograph';
import type { CellIndex, CellPatch, HalfState, HalfValue, PatchMap } from '../types';
import { emptyHalf, okHalf } from '../binding/halfTestKit';
import { ensureOverlay, headSize, linkSplit, renderOverlay, reservedHead, drawnWidth } from './overlay';
import { statusColor } from '../binding/color';
import { parsePathPoints, pointAt, polylineLength, slicePolyline, type Point } from './geometry';

/** The status of a patch, as `statusViewOf` gives it. */
type PatchStatus = NonNullable<CellPatch['statusView']>;

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">
  <g><g data-cell-id="n1"><g><rect x="10" y="10" width="50" height="30"/></g></g>
  <g data-cell-id="e1"><g><path d="M 0 0 L 100 0 L 100 50" fill="none" stroke="#333" pointer-events="stroke"/><path id="e1-arrow" d="M 100 50 L 98 46 L 102 46 Z" pointer-events="all"/></g><g id="e1-value"><text>10G</text></g>
    <g data-cell-id="lbl1"><g><rect x="90" y="20" width="20" height="10"/><text>edge label</text></g></g></g>
  <g data-cell-id="n2"><g><rect x="150" y="10" width="40" height="30"/></g></g>
  <g data-cell-id="e2"><g><path d="M 0 80 L 200 80" fill="none" stroke="#333" pointer-events="stroke"/></g></g>
  <g data-cell-id="n3"><g><image x="10" y="60" width="20" height="20"/></g></g></g>
</svg>`;

function build(d?: string): { root: SVGSVGElement; index: CellIndex } {
  const host = document.createElement('div');
  host.innerHTML = d ? SVG.replace('M 0 0 L 100 0 L 100 50', d) : SVG;
  const root = host.querySelector('svg') as SVGSVGElement;
  const index: CellIndex = new Map();
  const n1 = root.querySelector('[data-cell-id="n1"]') as SVGGElement;
  index.set('n1', {
    meta: cellMetaFromAttrs('n1', {}, false, 'n1'),
    group: n1,
    shape: n1.querySelector('rect')!,
    arrows: [],
    original: {},
  });
  const e1 = root.querySelector('[data-cell-id="e1"]') as SVGGElement;
  index.set('e1', {
    meta: cellMetaFromAttrs('e1', {}, true),
    group: e1,
    line: e1.querySelector('path')!,
    arrows: [e1.querySelector('#e1-arrow')!],
    original: {},
  });
  const e2 = root.querySelector('[data-cell-id="e2"]') as SVGGElement;
  index.set('e2', {
    meta: cellMetaFromAttrs('e2', {}, true),
    group: e2,
    line: e2.querySelector('path')!,
    arrows: [],
    original: {},
  });
  const n3 = root.querySelector('[data-cell-id="n3"]') as SVGGElement;
  index.set('n3', {
    meta: cellMetaFromAttrs('n3', {}, false, 'n3'),
    group: n3,
    shape: n3.querySelector('image')!,
    arrows: [],
    original: {},
  });
  return { root, index };
}
const half = (over: Partial<HalfValue> = {}): HalfValue => okHalf({ width: 4, label: '41 Mb/s · 41%', ...over });
const patch = (cellId: string, p: Partial<CellPatch>): CellPatch => ({
  cellId,
  urls: [],
  ...p,
  // Keep the existing geometry checks on the triangle style.
  ...(p.link ? { link: { arrow: 'triangle', ...p.link } } : {}),
});
const opts = { theme: createTheme(), maxWidth: 10 };

const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('arrow styles', () => {
  it('defaults to a point with no wings and follows the drawn width on refresh', () => {
    const { root, index } = build('M 0 0 L 200 0');
    let arrow: Element | null = null;
    for (const [width, length] of [
      [2, 8],
      [4, 9],
      [10, 12],
      [2, 8],
    ]) {
      renderOverlay(
        root,
        index,
        new Map([['e1', patch('e1', { link: { arrow: undefined, a2b: half({ width }), b2a: half() } })]]),
        opts
      );
      const next = root.querySelector('.dmap-arrow[data-dmap-half="a2b"]')!;
      expect(next.getAttribute('points')).toBe(`100,0 ${100 - length},${-width / 2} ${100 - length},${width / 2}`);
      if (arrow) {
        expect(next).toBe(arrow);
      }
      arrow = next;
      const end = root.querySelector('.dmap-half[data-dmap-half="a2b"]')!.getAttribute('points')!.split(' ').at(-1)!;
      // The shaft stops at the full-width base.
      expect(Number(end.split(',')[0])).toBeCloseTo(100 - length);
      expect(reservedHead(next)).toEqual([
        { x: 100, y: 0 },
        { x: 88, y: -5 },
        { x: 88, y: 5 },
      ]);
    }
  });

  it('draws no head for none and joins the flat halves at the split', () => {
    const { root, index } = build('M 0 0 L 200 0');
    const link = { arrow: 'none' as const, a2b: half(), b2a: half() };
    renderOverlay(root, index, new Map([['e1', patch('e1', { link })]]), opts);
    expect(root.querySelectorAll('.dmap-arrow')).toHaveLength(0);
    const lines = Array.from(root.querySelectorAll('.dmap-half'));
    expect(lines.map((p) => p.getAttribute('points'))).toEqual(['0,0 100,0', '100,0 200,0']);
    expect(lines.map((p) => p.getAttribute('stroke-linecap'))).toEqual(['butt', 'butt']);
    renderOverlay(root, index, new Map([['e1', patch('e1', { link: { ...link, b2a: undefined } })]]), opts);
    expect(root.querySelector('.dmap-half')!.getAttribute('points')).toBe('0,0 200,0');
  });

  it('joins flat none halves on a straight run when the path midpoint is a bend', () => {
    const { root, index } = build('M 0 0 L 100 0 L 100 100');
    renderOverlay(
      root,
      index,
      new Map([['e1', patch('e1', { link: { arrow: 'none', a2b: half(), b2a: half() } })]]),
      opts
    );
    const lines = Array.from(root.querySelectorAll('.dmap-half'), (line) => line.getAttribute('points')!.split(' '));
    expect(lines[0].at(-1)).toBe('84,0');
    expect(lines[1][0]).toBe('84,0');
    expect(root.querySelector('.dmap-arrow')).toBeNull();
  });

  it('keeps the point stroke joined to its base under a non-uniform path transform', () => {
    const { root, index } = build('M 0 0 L 200 0');
    index.get('e1')!.line!.setAttribute('transform', 'scale(2,1)');
    Object.assign(index.get('e1')!.line!, {
      getTotalLength: () => 200,
      getPointAtLength: (d: number) => ({ x: d, y: 0 }),
      getCTM: () => ({ a: 2, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    });
    renderOverlay(
      root,
      index,
      new Map([['e1', patch('e1', { link: { arrow: 'point', a2b: half({ width: 10 }), b2a: half({ width: 10 }) } })]]),
      opts
    );
    const end = root.querySelector('.dmap-half[data-dmap-half="a2b"]')!.getAttribute('points')!.split(' ').at(-1)!;
    expect(end).toBe('188,0');
  });

  it.each(['a2b', 'b2a'] as const)('tapers %s through a short terminal run to the port', (which) => {
    const d = which === 'a2b' ? 'M 0 0 L 100 0 L 100 50 L 106 50' : 'M 106 50 L 100 50 L 100 0 L 0 0';
    const { root, index } = build(d);
    renderOverlay(
      root,
      index,
      new Map([['e1', patch('e1', { link: { arrow: 'point', [which]: half({ width: 10 }) } })]]),
      opts
    );
    const head = root.querySelector('.dmap-arrow')!;
    const points = head.getAttribute('points')!.split(' ');
    expect(points[0]).toBe('106,50');
    expect(points).toContain('105,44');
    expect(points).toContain('95,44');
    expectSimple(readPoints(head));
    const line = root.querySelector('.dmap-half')!.getAttribute('points')!.split(' ');
    expect(which === 'a2b' ? line.at(-1) : line[0]).toBe('100,44');
    expect(reservedHead(head)?.length).toBeGreaterThan(3);
  });

  it.each(['a2b', 'b2a'] as const)('keeps the complete %s taper inside the stroke envelope', (which) => {
    for (const d of ['M0 0 L4 0 L0 1', 'M0 0 L10 0 L10 4 L14 4', 'M400 230 L480 230 L480 250 L486 250']) {
      const { root, index } = build(d);
      renderOverlay(
        root,
        index,
        new Map([['e1', patch('e1', { link: { arrow: 'point', [which]: half({ width: 10 }) } })]]),
        opts
      );
      const path = parsePathPoints(d);
      const head = readPoints(root.querySelector('.dmap-arrow')!);
      expectSimple(head);
      for (const p of head) {
        expect(distanceToPath(p, path), `${d}: ${JSON.stringify(p)}`).toBeLessThanOrEqual(5.008);
      }
    }
  });

  it.each(['a2b', 'b2a'] as const)('omits the %s shaft when the point takes the whole half', (which) => {
    for (const length of [0.0001, 0.01, 0.05, 0.1, 1, 7]) {
      const { root, index } = build(`M0 0 L${length} 0`);
      renderOverlay(
        root,
        index,
        new Map([['e1', patch('e1', { link: { arrow: 'point', [which]: half({ width: 10 }) } })]]),
        opts
      );
      expect(root.querySelector('.dmap-half')!.getAttribute('points')).toBe('');
      const head = readPoints(root.querySelector('.dmap-arrow')!);
      expect(head[0]).toEqual({ x: which === 'a2b' ? length : 0, y: 0 });
      expect(Math.hypot(head[1].x - head[2].x, head[1].y - head[2].y)).toBe(10);
    }
  });

  it('keeps both very short halves pointed and rejects a zero-length path', () => {
    for (const length of [0, 0.04]) {
      const { root, index } = build(`M0 0 L${length} 0`);
      renderOverlay(
        root,
        index,
        new Map([['e1', patch('e1', { link: { arrow: 'point', a2b: half(), b2a: half() } })]]),
        opts
      );
      expect(root.querySelectorAll('.dmap-arrow')).toHaveLength(length ? 2 : 0);
      for (const shaft of root.querySelectorAll('.dmap-half')) {
        expect(shaft.getAttribute('points')).toBe('');
      }
    }
  });

  it('uses paired offsets with matching arc positions at a bent point', () => {
    const d = 'M400 230 L480 230 L480 250 L486 250';
    const { root, index } = build(d);
    renderOverlay(
      root,
      index,
      new Map([['e1', patch('e1', { link: { arrow: 'point', a2b: half({ width: 10 }) } })]]),
      opts
    );
    const head = readPoints(root.querySelector('.dmap-arrow')!);
    expectPaired(
      head,
      slicePolyline(parsePathPoints(d), polylineLength(parsePathPoints(d)) - 12, polylineLength(parsePathPoints(d))),
      10
    );
  });

  it('keeps the bend in a subpixel point and preserves its full-width base', () => {
    const { root, index } = build('M0 0 L0.00002 0 L0.00002 0.00001');
    renderOverlay(
      root,
      index,
      new Map([['e1', patch('e1', { link: { arrow: 'point', a2b: half({ width: 10 }) } })]]),
      opts
    );
    const head = readPoints(root.querySelector('.dmap-arrow')!);
    expect(head.length).toBeGreaterThan(3);
    expectPaired(head, parsePathPoints('M0 0 L0.00002 0 L0.00002 0.00001'), 10);
    const n = (head.length - 1) / 2;
    expect(head[n]).toEqual({ x: 0, y: -5 });
    expect(head[n + 1]).toEqual({ x: 0, y: 5 });
  });

  it('rebuilds a retained link when its arrow style changes', () => {
    const { root, index } = build('M 0 0 L 200 0');
    for (const style of ['triangle', 'none', 'point'] as const) {
      renderOverlay(root, index, new Map([['e1', patch('e1', { link: { arrow: style, a2b: half() } })]]), opts);
      const heads = Array.from(root.querySelectorAll('.dmap-arrow'));
      expect(heads).toHaveLength(style === 'none' ? 0 : 1);
      if (heads[0]) {
        expect(heads[0].getAttribute('points')).toBe(
          style === 'triangle' ? '200,0 191,-6 191,6' : '200,0 191,-2 191,2'
        );
      }
    }
  });
});

describe('status paint of the halves', () => {
  const statusView: PatchStatus = {
    state: 'down',
    severity: 'down',
    refId: 'up',
    reason: 'Device down',
    conditionKey: 'health-zero',
    queryIds: ['up'],
    coverage: { available: 1, expected: 1 },
  };
  const round = (view: PatchStatus | undefined) =>
    new Map<string, CellPatch>([
      ['n1', { ...patch('n1', {}), statusView: view }],
      [
        'e1',
        {
          ...patch('e1', {
            link: { a2b: half(), b2a: emptyHalf({ color: '#00ff00', width: 4, label: '41 Mb/s · 41%' }) },
          }),
          statusView: view,
        },
      ],
    ]);
  const strokes = (root: SVGSVGElement) =>
    Array.from(root.querySelectorAll('.dmap-half'), (el) => el.getAttribute('stroke'));
  const fills = (root: SVGSVGElement) =>
    Array.from(root.querySelectorAll('.dmap-arrow'), (el) => el.getAttribute('fill'));

  it('a status that is not normal paints both halves and arrow heads in the status colour; the data attributes stay', () => {
    const { root, index } = build();
    const red = statusColor({ state: 'down' }, opts.theme);
    renderOverlay(root, index, round(statusView), opts);
    expect(strokes(root)).toEqual([red, red]);
    expect(fills(root)).toEqual([red, red]);
    const [a2b, b2a] = Array.from(root.querySelectorAll('.dmap-half'));
    expect(a2b.getAttribute('data-dmap-status')).toBe('ok');
    expect(b2a.getAttribute('data-dmap-status')).toBe('nodata');
    expect(b2a.getAttribute('data-dmap-step')).toBe('-1');
    // nothing is drawn on the device and no marker anywhere: the applier paints the shape
    expect(root.querySelectorAll('.dmap-status-marker, .dmap-status-summary')).toHaveLength(0);
    expect(root.querySelectorAll('[data-dmap-cell="n1"]')).toHaveLength(0);
    // the summary lives in a band above the diagram, never on top of it
    expect(root.querySelector('.dmap-status-summary')).toBeNull();
  });
  it('a normal status and a missing status leave the binding colours; the same elements are updated in place', () => {
    const { root, index } = build();
    renderOverlay(root, index, round(statusView), opts);
    const before = Array.from(root.querySelectorAll('.dmap-half, .dmap-arrow'));
    renderOverlay(root, index, round({ ...statusView, state: 'normal', reason: 'Healthy' }), opts);
    expect(strokes(root)).toEqual(['#00ff00', '#00ff00']);
    expect(Array.from(root.querySelectorAll('.dmap-half, .dmap-arrow'))).toEqual(before);
    renderOverlay(root, index, round({ ...statusView, state: 'missing', reason: 'No data' }), opts);
    expect(strokes(root)).toEqual(['#00ff00', '#00ff00']);
    renderOverlay(root, index, round({ ...statusView, state: 'warning' }), opts);
    const orange = statusColor({ state: 'warning' }, opts.theme);
    expect(strokes(root)).toEqual([orange, orange]);
    expect(Array.from(root.querySelectorAll('.dmap-half, .dmap-arrow'))).toEqual(before);
    renderOverlay(root, index, round(undefined), opts);
    expect(strokes(root)).toEqual(['#00ff00', '#00ff00']);
  });
  it('an image device gets a border rect in the status colour after its image; a normal status removes it (R4)', () => {
    const { root, index } = build();
    const image = index.get('n3')!.shape!;
    const red = statusColor({ state: 'down' }, opts.theme);
    const withView = (view: PatchStatus | undefined) =>
      new Map<string, CellPatch>([['n3', { ...patch('n3', {}), ...(view ? { statusView: view } : {}) }]]);
    renderOverlay(root, index, withView(statusView), opts);
    const border = root.querySelector('rect.dmap-status-border')!;
    expect(border).not.toBeNull();
    expect(border.previousElementSibling).toBe(image);
    expect(['x', 'y', 'width', 'height'].map((a) => border.getAttribute(a))).toEqual(['10', '60', '20', '20']);
    expect(border.getAttribute('stroke')).toBe(red);
    expect(border.getAttribute('stroke-width')).toBe('2');
    expect(border.getAttribute('fill')).toBe('none');
    expect(border.getAttribute('pointer-events')).toBe('none');
    expect(border.getAttribute('data-dmap-cell')).toBe('n3');
    // the same status: the same element; another colour: updated in place
    renderOverlay(root, index, withView({ ...statusView, reason: 'Power lost' }), opts);
    expect(root.querySelector('rect.dmap-status-border')!.isSameNode(border)).toBe(true);
    renderOverlay(root, index, withView({ ...statusView, state: 'warning' }), opts);
    expect(root.querySelector('rect.dmap-status-border')!.isSameNode(border)).toBe(true);
    expect(border.getAttribute('stroke')).toBe(statusColor({ state: 'warning' }, opts.theme));
    renderOverlay(root, index, withView({ ...statusView, state: 'normal', reason: 'Healthy' }), opts);
    expect(root.querySelectorAll('.dmap-status-border')).toHaveLength(0);
    renderOverlay(root, index, withView(statusView), opts);
    expect(root.querySelectorAll('.dmap-status-border')).toHaveLength(1);
    renderOverlay(root, index, withView(undefined), opts);
    expect(root.querySelectorAll('.dmap-status-border')).toHaveLength(0);
    // a rect device gets no border element: the applier paints its shape
    renderOverlay(root, index, new Map([['n1', { ...patch('n1', {}), statusView }]]), opts);
    expect(root.querySelectorAll('.dmap-status-border')).toHaveLength(0);
    // a new index removes the border of the old render
    renderOverlay(root, index, withView(statusView), opts);
    renderOverlay(root, new Map(index), new Map(), opts);
    expect(root.querySelectorAll('.dmap-status-border')).toHaveLength(0);
  });
  it('a new theme paints the same elements in its own status colour', () => {
    const { root, index } = build();
    const light = createTheme({ colors: { mode: 'light' } });
    const dark = createTheme({ colors: { mode: 'dark' } });
    renderOverlay(root, index, round(statusView), { ...opts, theme: light });
    const before = Array.from(root.querySelectorAll('.dmap-half'));
    expect(strokes(root)).toEqual([statusColor(statusView, light), statusColor(statusView, light)]);
    renderOverlay(root, index, round(statusView), { ...opts, theme: dark });
    expect(strokes(root)).toEqual([statusColor(statusView, dark), statusColor(statusView, dark)]);
    expect(statusColor(statusView, dark)).not.toBe(statusColor(statusView, light));
    expect(Array.from(root.querySelectorAll('.dmap-half'))).toEqual(before);
  });
});

describe('ensureOverlay', () => {
  it('creates one overlay group directly after the edge path and its arrow heads', () => {
    const { root, index } = build();
    const e1 = index.get('e1')!;
    const g = ensureOverlay(e1);
    expect(g.getAttribute('class')).toBe('dmap-overlay');
    expect(g.getAttribute('data-dmap-cell')).toBe('e1');
    expect(g.previousElementSibling).toBe(root.querySelector('#e1-arrow'));
    expect(g.parentElement).toBe(e1.line!.parentElement);
    expect(ensureOverlay(e1)).toBe(g);
  });
});

describe('renderOverlay', () => {
  it('draws an ok half and an unbound half as two halves, the unbound one in its grey', () => {
    const { root, index } = build();
    const unbound: HalfState = { status: 'unbound', color: '#808080', width: 2, label: 'unavailable', stepIndex: -1 };
    renderOverlay(root, index, new Map([['e1', patch('e1', { link: { a2b: half(), b2a: unbound } })]]), opts);
    expect(root.querySelectorAll('polyline.dmap-half')).toHaveLength(2);
    const a2b = root.querySelector('polyline.dmap-half[data-dmap-half="a2b"]')!;
    // the split is the middle (75): the corner is 25 away, more than the clearance (16); each
    // stroke stops at the middle of its head (10 long for a half 4 wide, 8 for one 2 wide)
    expect(a2b.getAttribute('points')).toBe('0,0 70.5,0');
    expect(a2b.getAttribute('stroke')).toBe('#00ff00');
    const b2a = root.querySelector('polyline.dmap-half[data-dmap-half="b2a"]')!;
    expect(b2a.getAttribute('points')).toBe('79,0 100,0 100,50');
    expect(b2a.getAttribute('stroke')).toBe('#808080');
    expect(b2a.getAttribute('data-dmap-status')).toBe('unbound');
  });
  it('draws two halves and two arrows for a two-way link, without value labels', () => {
    const { root, index } = build();
    const patches: PatchMap = new Map([
      [
        'e1',
        patch('e1', { link: { a2b: half(), b2a: half({ color: '#ff0000', stepIndex: 2, label: '90 Mb/s · 90%' }) } }),
      ],
    ]);
    renderOverlay(root, index, patches, opts);
    const halves = root.querySelectorAll('polyline.dmap-half');
    expect(halves).toHaveLength(2);
    const a2b = root.querySelector('polyline.dmap-half[data-dmap-half="a2b"]')!;
    expect(a2b.getAttribute('data-dmap-cell')).toBe('e1');
    expect(a2b.getAttribute('points')).toBe('0,0 70.5,0');
    expect(a2b.getAttribute('stroke')).toBe('#00ff00');
    expect(a2b.getAttribute('stroke-width')).toBe('4');
    expect(a2b.getAttribute('data-dmap-step')).toBe('0');
    expect(a2b.getAttribute('data-dmap-status')).toBe('ok');
    const b2a = root.querySelector('polyline.dmap-half[data-dmap-half="b2a"]')!;
    expect(b2a.getAttribute('points')).toBe('79.5,0 100,0 100,50');
    expect(b2a.getAttribute('data-dmap-step')).toBe('2');
    expect(root.querySelectorAll('polygon.dmap-arrow')).toHaveLength(2);
    // the values show in the hover card only
    expect(root.querySelectorAll('.dmap-label, .dmap-overlay text')).toHaveLength(0);
  });
  it('draws the whole edge as one half when only one series is bound', () => {
    const { root, index } = build();
    renderOverlay(root, index, new Map([['e1', patch('e1', { link: { b2a: half() } })]]), opts);
    const halves = root.querySelectorAll('polyline.dmap-half');
    expect(halves).toHaveLength(1);
    expect(halves[0].getAttribute('data-dmap-half')).toBe('b2a');
    // the stroke stops under the middle of the head at the port of A
    expect(halves[0].getAttribute('points')).toBe('4.5,0 100,0 100,50');
  });
  it('draws nothing for a text patch (no canvas sparklines)', () => {
    const { root, index } = build();
    renderOverlay(
      root,
      index,
      new Map([
        ['n1', patch('n1', { text: { status: 'ok', text: '41', value: 41, display: { text: '41', numeric: 41 } } })],
      ]),
      opts
    );
    expect(root.querySelectorAll('g.dmap-overlay')).toHaveLength(0);
  });
  it('clears the previous render', () => {
    const { root, index } = build();
    const p: PatchMap = new Map([['e1', patch('e1', { link: { a2b: half() } })]]);
    renderOverlay(root, index, p, opts);
    renderOverlay(root, index, p, opts);
    expect(root.querySelectorAll('polyline.dmap-half')).toHaveLength(1);
    expect(root.querySelectorAll('g.dmap-overlay')).toHaveLength(1);
    renderOverlay(root, index, new Map(), opts);
    expect(root.querySelectorAll('polyline.dmap-half')).toHaveLength(0);
    expect(root.querySelectorAll('g.dmap-overlay')).toHaveLength(0);
  });
  it('draws the halves above the edge path and below the labels and the later cells', () => {
    const { root, index } = build();
    const patches: PatchMap = new Map([['e1', patch('e1', { link: { a2b: half(), b2a: half() } })]]);
    renderOverlay(root, index, patches, opts);
    const path = index.get('e1')!.line!;
    const items = Array.from(root.querySelectorAll('.dmap-half, .dmap-arrow'));
    expect(items).toHaveLength(4);
    for (const item of items) {
      expect(before(path, item)).toBe(true);
      // the value label of the edge, the link-label cell and a node drawn after the edge stay on top
      expect(before(item, root.querySelector('#e1-value text')!)).toBe(true);
      expect(before(item, root.querySelector('[data-cell-id="lbl1"] text')!)).toBe(true);
      expect(before(item, root.querySelector('[data-cell-id="n2"]')!)).toBe(true);
    }
  });
});

describe('renderOverlay keeps its elements across refreshes', () => {
  const statusView: PatchStatus = {
    state: 'down',
    severity: 'down',
    refId: 'up',
    reason: 'Device down',
    conditionKey: 'k',
    queryIds: ['q'],
    coverage: { available: 1, expected: 1 },
  };
  /** Two links and a status cell; new objects on every call. */
  const round = (a2b: Partial<HalfValue> = {}, view: PatchStatus | null = statusView) =>
    new Map<string, CellPatch>([
      ['e1', patch('e1', { link: { a2b: half(a2b), b2a: half({ color: '#ff0000', stepIndex: 2 }) } })],
      ['e2', patch('e2', { link: { a2b: half() } })],
      ['n1', { ...patch('n1', {}), ...(view ? { statusView: view } : {}) }],
    ]);
  const observe = (root: SVGSVGElement) => {
    const observer = new MutationObserver(() => {});
    observer.observe(root, { attributes: true, childList: true, subtree: true, characterData: true });
    return observer;
  };
  const strokes = (root: SVGSVGElement, cell: string) =>
    Array.from(root.querySelectorAll(`.dmap-half[data-dmap-cell="${cell}"], .dmap-arrow[data-dmap-cell="${cell}"]`));
  const same = (a: Element[], b: Element[]) => a.length === b.length && a.every((el, i) => el.isSameNode(b[i]));

  it('a second render with equal halves keeps the same elements and writes nothing', () => {
    const { root, index } = build();
    renderOverlay(root, index, round(), opts);
    const before = strokes(root, 'e1');
    const observer = observe(root);
    renderOverlay(root, index, round(), opts);
    expect(observer.takeRecords()).toHaveLength(0);
    expect(same(before, strokes(root, 'e1'))).toBe(true);
    expect(root.querySelectorAll('polyline.dmap-half')).toHaveLength(3);
  });
  it('the drawn width keeps the configured endpoints: a fractional min and max draw as they are, a width inside rounds to a quarter', () => {
    const { root, index } = build();
    const narrow = { theme: opts.theme, minWidth: 0.1, maxWidth: 2.13 };
    renderOverlay(root, index, round({ width: 0.1 }), narrow);
    const [line] = strokes(root, 'e1');
    // the thinnest link stays visible: 0.1 is not rounded to 0
    expect(line.getAttribute('stroke-width')).toBe('0.1');
    renderOverlay(root, index, round({ width: 2.13 }), narrow);
    expect(line.getAttribute('stroke-width')).toBe('2.13');
    renderOverlay(root, index, round({ width: 1.1 }), narrow);
    expect(line.getAttribute('stroke-width')).toBe('1');
    // a max below the quarter grid is never exceeded
    const wide = { theme: opts.theme, minWidth: 2, maxWidth: 9.9 };
    renderOverlay(root, index, round({ width: 9.9 }), wide);
    expect(strokes(root, 'e1')[0].getAttribute('stroke-width')).toBe('9.9');
    expect(drawnWidth(0.1, { min: 0, max: 10 })).toBe(0.1);
    expect(drawnWidth(0, { min: 0, max: 10 })).toBe(0);
    expect(drawnWidth(4.1, { min: 2, max: 10 })).toBe(4);
    expect(drawnWidth(2.13, { min: 2.13, max: 2.13 })).toBe(2.13);
  });
  it('an endpoint that the quarter grid would round inward stays exact; a width just inside it is on the grid', () => {
    const { root, index } = build();
    const inward = { theme: opts.theme, minWidth: 1.2, maxWidth: 2.1 };
    renderOverlay(root, index, round({ width: 1.2 }), inward);
    const [line] = strokes(root, 'e1');
    expect(line.getAttribute('stroke-width')).toBe('1.2');
    renderOverlay(root, index, round({ width: 2.1 }), inward);
    expect(line.getAttribute('stroke-width')).toBe('2.1');
    // just inside each endpoint: the nearest quarter, which lies inside the range
    renderOverlay(root, index, round({ width: 1.21 }), inward);
    expect(line.getAttribute('stroke-width')).toBe('1.25');
    renderOverlay(root, index, round({ width: 2.09 }), inward);
    expect(line.getAttribute('stroke-width')).toBe('2');
    expect(drawnWidth(1.2, { min: 1.2, max: 10 })).toBe(1.2);
    expect(drawnWidth(2.1, { min: 0.1, max: 2.1 })).toBe(2.1);
    expect(drawnWidth(1.21, { min: 1.2, max: 2.1 })).toBe(1.25);
    expect(drawnWidth(2.09, { min: 1.2, max: 2.1 })).toBe(2);
    // a width beyond an endpoint, or one the grid would take past an endpoint, is the endpoint
    expect(drawnWidth(0.5, { min: 1.2, max: 2.1 })).toBe(1.2);
    expect(drawnWidth(2.5, { min: 1.2, max: 2.1 })).toBe(2.1);
    expect(drawnWidth(1.31, { min: 1.3, max: 1.4 })).toBe(1.3);
    expect(drawnWidth(1.39, { min: 1.3, max: 1.4 })).toBe(1.4);
  });
  it('a colour and width change updates the same elements in place and keeps the cut of the labels', () => {
    const { root, index } = build();
    renderOverlay(root, index, round(), opts);
    const [line, arrow] = strokes(root, 'e1');
    line.setAttribute('stroke-dasharray', '10 5 100 0');
    const observer = observe(root);
    renderOverlay(root, index, round({ color: '#0000ff', width: 7, stepIndex: 3, status: 'ok' }), opts);
    const records = observer.takeRecords();
    expect(records.length).toBeGreaterThan(0);
    records.forEach((r) => expect(r.type).toBe('attributes'));
    records.forEach((r) => expect([line, arrow]).toContain(r.target));
    expect(line.getAttribute('stroke')).toBe('#0000ff');
    expect(line.getAttribute('stroke-width')).toBe('7');
    expect(line.getAttribute('data-dmap-step')).toBe('3');
    expect(line.getAttribute('stroke-dasharray')).toBe('10 5 100 0');
    expect(arrow.getAttribute('fill')).toBe('#0000ff');
    // the other link is not touched
    expect(same(strokes(root, 'e2'), strokes(root, 'e2'))).toBe(true);
  });
  it('a half that goes rebuilds the layer of that link only', () => {
    const { root, index } = build();
    renderOverlay(root, index, round(), opts);
    const e1 = strokes(root, 'e1');
    const e2 = strokes(root, 'e2');
    const next = round();
    next.get('e1')!.link = { arrow: 'triangle', a2b: half() };
    renderOverlay(root, index, next, opts);
    const after = strokes(root, 'e1');
    expect(after).toHaveLength(2);
    expect(after.some((el) => e1.includes(el))).toBe(false);
    expect(after[0].getAttribute('points')).toBe('0,0 100,0 100,45.5');
    expect(same(e2, strokes(root, 'e2'))).toBe(true);
    expect(root.querySelectorAll('g.dmap-overlay')).toHaveLength(2);
  });
  it('a status cell draws nothing of its own; a status on a link changes no element count', () => {
    const { root, index } = build();
    renderOverlay(root, index, round(), opts);
    expect(root.querySelectorAll('[data-dmap-cell="n1"]')).toHaveLength(0);
    const count = root.querySelectorAll('*').length;
    renderOverlay(root, index, round({}, { ...statusView, state: 'normal', reason: 'Healthy' }), opts);
    renderOverlay(root, index, round({}, null), opts);
    expect(root.querySelectorAll('*')).toHaveLength(count);
  });
  it('the child order on an edge is path, overlay without arrow heads and path, arrow, overlay with them, also after a rebuild', () => {
    const { root, index } = build();
    const order = () =>
      Array.from(index.get('e2')!.line!.parentElement!.children).map((c) =>
        c.localName === 'path' ? 'path' : c.getAttribute('class')
      );
    const withStatus = (b2a: boolean) =>
      new Map<string, CellPatch>([
        ['e2', { ...patch('e2', { link: { a2b: half(), ...(b2a ? { b2a: half() } : {}) } }), statusView }],
      ]);
    renderOverlay(root, index, withStatus(true), opts);
    expect(order()).toEqual(['path', 'dmap-overlay']);
    // a half goes: the layer is built again in the same place
    renderOverlay(root, index, withStatus(false), opts);
    expect(order()).toEqual(['path', 'dmap-overlay']);
    renderOverlay(root, index, new Map([['e1', { ...patch('e1', { link: { a2b: half() } }), statusView }]]), opts);
    const e1 = Array.from(index.get('e1')!.line!.parentElement!.children).map((c) => c.getAttribute('class') ?? c.id);
    expect(e1).toEqual([null, 'e1-arrow', 'dmap-overlay'].map((v) => v ?? expect.anything()));
  });
  it('a link patch that goes removes its overlay; a new index removes every element of the old render', () => {
    const { root, index } = build();
    renderOverlay(root, index, round(), opts);
    const next = round();
    next.delete('e2');
    renderOverlay(root, index, next, opts);
    expect(strokes(root, 'e2')).toHaveLength(0);
    expect(root.querySelectorAll('g.dmap-overlay')).toHaveLength(1);
    const e1 = strokes(root, 'e1');
    // the same elements under a new index: the state of the old index does not apply
    renderOverlay(root, new Map(index), next, opts);
    expect(root.querySelectorAll('g.dmap-overlay')).toHaveLength(1);
    expect(strokes(root, 'e1').some((el) => e1.includes(el))).toBe(false);
  });
});

describe('arrow tip position', () => {
  /** the free path from a tip to the bends: the longest head (12 at max 10), at least 16 */
  const CLEAR = 16;
  const tipOf = (root: SVGSVGElement, which: 'a2b' | 'b2a') => {
    const [x, y] = root
      .querySelector(`.dmap-arrow[data-dmap-half="${which}"]`)!
      .getAttribute('points')!
      .split(' ')[0]
      .split(',')
      .map(Number);
    return { x, y };
  };
  const draw = (d: string, link: CellPatch['link']) => {
    const { root, index } = build(d);
    renderOverlay(root, index, new Map([['e1', patch('e1', { link })]]), opts);
    return root;
  };
  const both = { a2b: half(), b2a: half() };
  // distance from the tip to the nearest vertex of the polyline
  const toBend = (tip: { x: number; y: number }, vertices: Array<[number, number]>) =>
    Math.min(...vertices.map(([x, y]) => Math.hypot(x - tip.x, y - tip.y)));

  it('moves both tips off the corner of an L-shaped path and keeps them together', () => {
    // L = 200: the middle is the corner at (100, 0)
    const root = draw('M 0 0 L 100 0 L 100 100', both);
    const tip = tipOf(root, 'a2b');
    expect(tipOf(root, 'b2a')).toEqual(tip);
    expect(toBend(tip, [[100, 0]])).toBeGreaterThanOrEqual(CLEAR);
    expect(tip).toEqual({ x: 84, y: 0 });
    const a2b = root.querySelector('.dmap-half[data-dmap-half="a2b"]')!.getAttribute('points')!.split(' ');
    const b2a = root.querySelector('.dmap-half[data-dmap-half="b2a"]')!.getAttribute('points')!.split(' ');
    // each stroke stops at the middle of its head (9 long for a half 4 wide), on both sides of the tip
    expect(a2b[a2b.length - 1]).toBe('79.5,0');
    expect(b2a[0]).toBe('88.5,0');
    expect(a2b[0]).toBe('0,0');
    expect(b2a[b2a.length - 1]).toBe('100,100');
  });
  it('moves both tips out of the jog of a Z-shaped path', () => {
    // L = 230: the middle (115) lies inside the 30 px jog between 100 and 130
    const root = draw('M 0 0 L 100 0 L 100 30 L 200 30', both);
    const tip = tipOf(root, 'a2b');
    expect(tipOf(root, 'b2a')).toEqual(tip);
    expect(
      toBend(tip, [
        [100, 0],
        [100, 30],
      ])
    ).toBeGreaterThanOrEqual(CLEAR);
  });
  it('keeps the middle of a straight path', () => {
    const root = draw('M 0 0 L 120 0 L 200 0', both);
    expect(tipOf(root, 'a2b')).toEqual({ x: 100, y: 0 });
  });
  it('keeps the middle when it has the clearance although the path bends elsewhere', () => {
    const root = draw('M 0 0 L 200 0 L 200 20', both);
    expect(tipOf(root, 'a2b')).toEqual({ x: 110, y: 0 });
  });
  it('uses the middle of the longest straight run when no run is long enough', () => {
    // runs of 20, 25 and 15 px: none has 2 * 16 px
    const root = draw('M 0 0 L 20 0 L 20 25 L 35 25', both);
    expect(tipOf(root, 'a2b')).toEqual({ x: 20, y: 12.5 });
  });
  it('keeps the tip of a single direction at the port', () => {
    expect(tipOf(draw('M 0 0 L 100 0 L 100 50', { a2b: half() }), 'a2b')).toEqual({ x: 100, y: 50 });
    expect(tipOf(draw('M 0 0 L 100 0 L 100 50', { b2a: half() }), 'b2a')).toEqual({ x: 0, y: 0 });
  });
  it('pulls the tip of a single direction back from a bend near the port', () => {
    // the last bend is 6 px before the port at (100, 56)
    const a2b = tipOf(draw('M 0 0 L 100 0 L 100 50 L 106 50', { a2b: half() }), 'a2b');
    expect(
      toBend(a2b, [
        [100, 50],
        [100, 0],
      ])
    ).toBeGreaterThanOrEqual(CLEAR);
    const b2a = tipOf(draw('M 0 0 L 6 0 L 6 50 L 106 50', { b2a: half() }), 'b2a');
    expect(
      toBend(b2a, [
        [6, 0],
        [6, 50],
      ])
    ).toBeGreaterThanOrEqual(CLEAR);
  });
  it('keeps the tip of a single direction at the port behind a 20-unit jetty: the longest head fits on it', () => {
    expect(tipOf(draw('M 0 0 L 100 0 L 100 20', { a2b: half() }), 'a2b')).toEqual({ x: 100, y: 20 });
    expect(tipOf(draw('M 0 0 L 20 0 L 20 100', { b2a: half() }), 'b2a')).toEqual({ x: 0, y: 0 });
  });
  /** The path measured by the engine (getTotalLength) with its own CTM; the overlay group draws in root units. */
  const drawMeasured = (
    d: string,
    length: number,
    along: (d: number) => { x: number; y: number },
    ctm: object,
    link: CellPatch['link'] = both,
    options = opts
  ) => {
    const { root, index } = build(d);
    Object.assign(index.get('e1')!.line!, { getTotalLength: () => length, getPointAtLength: along, getCTM: () => ctm });
    // an engine with getTotalLength has getCTM on every element
    const proto = SVGElement.prototype as unknown as { getCTM?: () => unknown };
    proto.getCTM = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    try {
      renderOverlay(root, index, new Map([['e1', patch('e1', { link })]]), options);
    } finally {
      delete proto.getCTM;
    }
    return root;
  };
  const pointsOf = (root: SVGSVGElement, cls: string) =>
    Array.from(root.querySelectorAll(`.${cls}`), (el) => el.getAttribute('points')!.split(' '));
  it('keeps the point head whole on a diagonal bent path when the engine length differs by rounding', () => {
    const d = 'M 10 10 L 200.7 60.2 L 215.3 30.1';
    const pts = parsePathPoints(d);
    const exact = polylineLength(pts);
    const ident = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const head = (length: number, width: number) => {
      const root = drawMeasured(
        d,
        length,
        (at) => pointAt(pts, at),
        ident,
        { arrow: 'point', a2b: half({ width }), b2a: half({ width }) },
        { ...opts, maxWidth: width }
      );
      return Array.from(root.querySelectorAll('.dmap-arrow'), (el) => readPoints(el));
    };
    const area = (poly: Point[]) =>
      Math.abs(
        poly.reduce((sum, p, i) => sum + p.x * poly[(i + 1) % poly.length].y - poly[(i + 1) % poly.length].x * p.y, 0)
      ) / 2;
    for (const width of [4, 10, 20, 30, 40, 60, 80, 110]) {
      const reference = head(exact, width);
      for (const length of [Math.fround(exact), exact * (1 + 1e-8), exact * (1 - 1e-8)]) {
        const heads = head(length, width);
        expect(heads).toHaveLength(reference.length);
        heads.forEach((h, i) => {
          expect(area(h), `width ${width}`).toBeGreaterThan(area(reference[i]) * 0.99);
          expect(area(h), `width ${width}`).toBeCloseTo(area(reference[i]), 1);
        });
      }
    }
  });
  it('measures the clearance in the units of the overlay when the path is scaled', () => {
    const along = (d: number) => (d <= 400 ? { x: d, y: 0 } : { x: 400, y: d - 400 });
    const root = drawMeasured('M 0 0 L 400 0 L 400 400', 800, along, { a: 0.25, b: 0, c: 0, d: 0.25, e: 0, f: 0 });
    expect(pointsOf(root, 'dmap-half')).toHaveLength(2);
    expect(pointsOf(root, 'dmap-arrow')).toHaveLength(2);
    // the corner is at (100, 0) in the overlay; the split is 336 local units, the tip (84, 0) in the overlay
    const tip = tipOf(root, 'a2b');
    expect(toBend(tip, [[100, 0]])).toBeGreaterThanOrEqual(CLEAR - 0.01);
    expect(tip).toEqual({ x: 84, y: 0 });
    expect(tipOf(root, 'b2a')).toEqual({ x: 84, y: 0 });
    // the cut under the head is in the units of the overlay too: 4.5 there, 18 local units
    const b2a = root.querySelector('.dmap-half[data-dmap-half="b2a"]')!.getAttribute('points')!.split(' ');
    expect(b2a[0]).toBe('88.5,0');
    expect(b2a[b2a.length - 1]).toBe('100,100');
  });
  it('draws a path with its own scale(0) collapsed to one point, not at its local size', () => {
    const root = drawMeasured('M 0 0 L 200 0', 200, (d) => ({ x: d, y: 0 }), { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 });
    for (const pts of pointsOf(root, 'dmap-half')) {
      expect(new Set(pts)).toEqual(new Set(['0,0']));
    }
  });
});

describe('linkSplit', () => {
  it('the split is the middle of a straight path, and moves off a corner by the longest head, at least 16', () => {
    const geo = { length: 200, bends: [], unit: 1, matrix: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } };
    expect(linkSplit({ ...geo, pointAt: () => ({ x: 0, y: 0, angle: 0 }), polyline: () => [] }, 10)).toBe(100);
    const bent = { ...geo, bends: [100], pointAt: () => ({ x: 0, y: 0, angle: 0 }), polyline: () => [] };
    // thin links only (max 2): 8 + 8, as before the heads grew
    expect(linkSplit(bent, 2)).toBe(84);
    // max 10: the longest head is 12, so 16 as before the heads grew
    expect(linkSplit(bent, 10)).toBe(84);
    // max 30: the longest head is 22
    expect(linkSplit(bent, 30)).toBe(78);
    // the clearance is in the units of the path: a path drawn at half size keeps 32 of its own units
    expect(linkSplit({ ...bent, unit: 0.5 }, 10)).toBe(68);
  });
});

describe('the arrow head grows with the drawn width', () => {
  const pts = (el: Element) =>
    el
      .getAttribute('points')!
      .split(' ')
      .map((p) => p.split(',').map(Number));
  const head = (root: SVGSVGElement, which: 'a2b' | 'b2a') =>
    root.querySelector(`.dmap-arrow[data-dmap-half="${which}"]`)!;
  const line = (root: SVGSVGElement, which: 'a2b' | 'b2a') =>
    root.querySelector(`.dmap-half[data-dmap-half="${which}"]`)!;
  /** the length and the base of a drawn head */
  const sizeOf = (el: Element) => {
    const [tip, b1, b2] = pts(el);
    return {
      length: Math.hypot(tip[0] - (b1[0] + b2[0]) / 2, tip[1] - (b1[1] + b2[1]) / 2),
      base: Math.hypot(b1[0] - b2[0], b1[1] - b2[1]),
    };
  };
  const draw = (d: string, link: CellPatch['link'], o = opts) => {
    const { root, index } = build(d);
    renderOverlay(root, index, new Map([['e1', patch('e1', { link })]]), o);
    return { root, index };
  };

  it('is 8 by 8 for a thin half; above, each unit of width adds 2 to the base and 0.5 to the length', () => {
    expect(headSize(1, 10)).toEqual({ length: 8, base: 8 });
    expect(headSize(2, 10)).toEqual({ length: 8, base: 8 });
    expect(headSize(5.36, 10).length).toBeCloseTo(9.68);
    expect(headSize(5.36, 10).base).toBeCloseTo(14.72);
    expect(headSize(10, 10)).toEqual({ length: 12, base: 24 });
    // never more than the head of the widest half
    expect(headSize(14, 10)).toEqual({ length: 12, base: 24 });
  });
  it('has a base at least twice as wide as its stroke at every width from 2 to 10', () => {
    for (let w = 2; w <= 10; w += 0.5) {
      expect(headSize(w, 10).base / w).toBeGreaterThanOrEqual(2);
    }
  });
  it('a wide half has a wide head; the stroke stops at the middle of the head, so the tip stays sharp', () => {
    const { root } = draw('M 0 0 L 200 0', { a2b: half({ width: 10 }), b2a: half({ width: 2 }) });
    expect(sizeOf(head(root, 'a2b'))).toEqual({ length: 12, base: 24 });
    expect(pts(head(root, 'a2b'))[0]).toEqual([100, 0]);
    expect(line(root, 'a2b').getAttribute('points')).toBe('0,0 94,0');
    // the thin half keeps the head of today
    expect(sizeOf(head(root, 'b2a'))).toEqual({ length: 8, base: 8 });
    expect(pts(head(root, 'b2a'))[0]).toEqual([100, 0]);
    expect(line(root, 'b2a').getAttribute('points')).toBe('104,0 200,0');
  });
  it('a one-way half cuts its stroke at the port end only; a tip back from the port keeps the full stroke', () => {
    const atPort = draw('M 0 0 L 100 0 L 100 50', { a2b: half({ width: 10 }) }).root;
    expect(line(atPort, 'a2b').getAttribute('points')).toBe('0,0 100,0 100,44');
    const back = draw('M 0 0 L 100 0 L 100 50', { b2a: half({ width: 10 }) }).root;
    expect(line(back, 'b2a').getAttribute('points')).toBe('6,0 100,0 100,50');
    // the last run (6) is shorter than the clearance: the tip stands back from the port, on the long run
    const pulled = draw('M 0 0 L 100 0 L 100 50 L 106 50', { a2b: half({ width: 10 }) }).root;
    expect(line(pulled, 'a2b').getAttribute('points')).toBe('0,0 100,0 100,50 106,50');
  });
  it('a width change redraws the half and its head in the same elements; the tip and the reserved head stay', () => {
    const { root, index } = draw('M 0 0 L 200 0', { a2b: half({ width: 2 }), b2a: half() });
    const [a, h] = [line(root, 'a2b'), head(root, 'a2b')];
    const reserve = reservedHead(h);
    expect(reserve?.map((p) => [p.x, p.y])).toEqual([
      [100, 0],
      [88, -12],
      [88, 12],
    ]);
    renderOverlay(
      root,
      index,
      new Map([['e1', patch('e1', { link: { a2b: half({ width: 10 }), b2a: half() } })]]),
      opts
    );
    expect(line(root, 'a2b')).toBe(a);
    expect(head(root, 'a2b')).toBe(h);
    expect(sizeOf(h)).toEqual({ length: 12, base: 24 });
    expect(pts(h)[0]).toEqual([100, 0]);
    expect(a.getAttribute('points')).toBe('0,0 94,0');
    expect(reservedHead(h)).toBe(reserve);
    // and back to thin
    renderOverlay(
      root,
      index,
      new Map([['e1', patch('e1', { link: { a2b: half({ width: 2 }), b2a: half() } })]]),
      opts
    );
    expect(sizeOf(h)).toEqual({ length: 8, base: 8 });
    expect(a.getAttribute('points')).toBe('0,0 96,0');
  });
  it('a new max width builds the layer again and moves the split', () => {
    const link = { a2b: half(), b2a: half() };
    const { root, index } = draw('M 0 0 L 100 0 L 100 100', link, { ...opts, maxWidth: 2 });
    const before = head(root, 'a2b');
    expect(pts(before)[0]).toEqual([84, 0]);
    // max 30: the longest head is 22, more than the 16 of a thin link
    renderOverlay(root, index, new Map([['e1', patch('e1', { link })]]), { ...opts, maxWidth: 30 });
    expect(head(root, 'a2b')).not.toBe(before);
    expect(pts(head(root, 'a2b'))[0]).toEqual([78, 0]);
  });
});

function readPoints(el: Element): Point[] {
  return el
    .getAttribute('points')!
    .split(' ')
    .filter(Boolean)
    .map((p) => {
      const [x, y] = p.split(',').map(Number);
      return { x, y };
    });
}

function distanceToPath(p: Point, path: Point[]): number {
  return Math.min(
    ...path.slice(1).map((b, i) => {
      const a = path[i];
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    })
  );
}

function expectSimple(polygon: Point[]): void {
  const cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i],
      b = polygon[(i + 1) % polygon.length];
    for (let j = i + 2; j < polygon.length; j++) {
      if (i === 0 && j === polygon.length - 1) {
        continue;
      }
      const c = polygon[j],
        d = polygon[(j + 1) % polygon.length];
      expect(
        cross(a, b, c) * cross(a, b, d) < -1e-10 && cross(c, d, a) * cross(c, d, b) < -1e-10,
        `crossed edges ${i},${j}`
      ).toBe(false);
    }
  }
}

function expectPaired(head: Point[], taper: Point[], width: number): void {
  expect(head.length % 2).toBe(1);
  const pairs = (head.length - 1) / 2;
  expect(Math.hypot(head[pairs].x - head[pairs + 1].x, head[pairs].y - head[pairs + 1].y)).toBeCloseTo(width, 2);
  for (let i = 1; i <= pairs; i++) {
    const a = head[i],
      b = head[head.length - i];
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    expect(distanceToPath(middle, taper)).toBeLessThanOrEqual(0.008);
    expect(Math.hypot(a.x - middle.x, a.y - middle.y)).toBeCloseTo(Math.hypot(b.x - middle.x, b.y - middle.y), 6);
  }
}
