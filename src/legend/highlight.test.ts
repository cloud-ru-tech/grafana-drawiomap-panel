import { describe, expect, it } from 'vitest';
import { buildCellIndex } from '../render/svgStage';
import { highlightCells, LEGEND_STAGE_CSS } from './highlight';

describe('highlightCells', () => {
  const host = document.createElement('div');
  host.innerHTML = `<svg><g data-cell-id="a"><rect/></g><g data-cell-id="icon-a"><ellipse/></g>
    <g data-cell-id="b"><rect/></g><g data-cell-id="free"><rect/></g></svg>`;
  const root = host.querySelector('svg')!;
  const cells = buildCellIndex(root);
  cells.get('icon-a')!.ownerId = 'a';
  const classes = (id: string) => [...cells.get(id)!.group.classList].sort();
  it('marks the hit cells and their parts, and the other legend cells as members that dim', () => {
    highlightCells(root, cells, ['a', 'b'], ['a']);
    expect(root.classList.contains('dmap-legend-active')).toBe(true);
    expect(classes('a')).toEqual(['dmap-legend-hit', 'dmap-legend-member']);
    expect(classes('icon-a')).toEqual(['dmap-legend-hit', 'dmap-legend-member']);
    expect(classes('b')).toEqual(['dmap-legend-member']);
    expect(classes('free')).toEqual([]);
  });
  it('clears all marks without hits', () => {
    highlightCells(root, cells, ['a', 'b'], ['a']);
    highlightCells(root, cells, ['a', 'b'], null);
    expect(root.classList.contains('dmap-legend-active')).toBe(false);
    for (const id of ['a', 'icon-a', 'b']) {
      expect(classes(id)).toEqual([]);
    }
  });

  it('the dim rule matches the cell groups that are not hits, not the copies of the Hover focus', () => {
    const dim = LEGEND_STAGE_CSS.split('\n')
      .find((rule) => rule.includes('opacity: 0.2'))!
      .replace(/^& /, '')
      .replace(/\s*\{.*$/, '');
    highlightCells(root, cells, ['a', 'b'], ['a']);
    // linkFocus copies a group with its classes and without data-cell-id
    const copy = cells.get('b')!.group.cloneNode(true) as Element;
    copy.removeAttribute('data-cell-id');
    const layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    layer.appendChild(copy);
    root.appendChild(layer);
    expect([...host.querySelectorAll(dim)].map((el) => el.getAttribute('data-cell-id'))).toEqual(['b']);
    layer.remove();
  });
});
