import React from 'react';
import type { StandardEditorContext } from '@grafana/data';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { diagramAttrNames, HighlightByEditor, nextEntries } from './HighlightByEditor';
import type { Options } from '../types';

describe('diagramAttrNames', () => {
  it('gives the attribute names of the cells that can carry a value: valid, not reserved, lower case, once, sorted', () => {
    const svg =
      '<svg><g data-cell-id="0" data-meta-pg-schema="1" data-meta-datasource="vm">' +
      '<g data-cell-id="1" data-meta-layer="x">' +
      '<g data-cell-id="a" data-meta-label="a" data-meta-Rack="r1" data-meta-role="leaf" data-meta-pg-kind="node"><rect/></g>' +
      '<g data-cell-id="b" data-meta-rack="r2" data-meta-xmlns="x" data-meta-id="b" data-meta-__proto__="p"><rect/></g>' +
      // a draw.io group: it draws nothing, but it is below the layer
      '<g data-cell-id="grp" data-meta-site="s1"><g data-cell-id="c"><rect/></g></g>' +
      '</g></g></svg>';
    expect(diagramAttrNames(svg)).toEqual(['rack', 'role', 'site']);
    expect(diagramAttrNames(undefined)).toEqual([]);
  });

  it('offers no name whose only values are empty: it gives no choice', () => {
    const svg =
      '<svg><g data-cell-id="0"><g data-cell-id="1">' +
      '<g data-cell-id="a" data-meta-rack="" data-meta-role="leaf"><rect/></g>' +
      '</g></g></svg>';
    expect(diagramAttrNames(svg)).toEqual(['role']);
  });

  it('reads the drawn parts of a cell only when its id and place leave the question open', () => {
    const svg =
      '<svg><g data-cell-id="0" data-meta-site="s"><g data-cell-id="pg-layer~a"><g data-cell-id="pg-canvas">' +
      '<g data-cell-id="n" data-meta-role="leaf"><g data-cell-id="m" data-meta-rack="r"><rect/></g></g>' +
      '</g></g></g></svg>';
    const query = vi.spyOn(Element.prototype, 'querySelectorAll');
    try {
      expect(diagramAttrNames(svg)).toEqual(['rack', 'role']);
      const asked = query.mock.contexts.map((el) => (el as Element).getAttribute?.('data-cell-id')).filter(Boolean);
      // 0, the layer and the canvas are canvas cells by id; n and m are below a cell that is not the root
      expect(asked).toEqual([]);
    } finally {
      query.mockRestore();
    }
  });

  it('offers no name that only the root cell of the L1 demo carries', () => {
    const l1 = readFileSync(resolve(__dirname, '..', '..', 'fixtures', 'demo', 'svg', 'demo-l1.svg'), 'utf8');
    const names = diagramAttrNames(l1);
    expect(names).not.toContain('datasource');
    expect(names).toEqual(expect.arrayContaining(['rack', 'role', 'room', 'site', 'location']));
  });
});

describe('nextEntries', () => {
  it('saves the canonical text of each entry once, in order', () => {
    expect(nextEntries([' Rack ', 'Site / Room / rack', 'rack'])).toEqual({ entries: ['rack', 'site/room/rack'] });
  });
  it('refuses a text that is not a valid entry, and names a bad part of a path once', () => {
    expect(nextEntries(['rack', 'pg-kind'])).toEqual({
      error: '"pg-kind": The name pg-kind is reserved. The panel or draw.io owns it.',
    });
    expect(nextEntries(['site/pg-kind/rack'])).toEqual({
      error: '"site/pg-kind/rack": pg-kind: The name pg-kind is reserved. The panel or draw.io owns it.',
    });
    expect(nextEntries(['site//rack'])).toEqual({ error: '"site//rack": Enter a name before and after each /.' });
  });
});

describe('HighlightByEditor', () => {
  it('shows the saved entries; a saved value that is not a list shows none', () => {
    // MultiCombobox measures the chips with a canvas; jsdom has none
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: () => ({ width: 40 }),
    } as unknown as CanvasRenderingContext2D);
    const context = { data: [], options: { diagram: { svg: '' } } } as unknown as StandardEditorContext<Options>;
    const item = { id: 'highlightBy', name: 'Highlight by' } as never;
    const view = render(
      <HighlightByEditor value={['role', 'site/room/rack']} onChange={vi.fn()} context={context} item={item} />
    );
    expect(screen.getByText('role')).toBeTruthy();
    // jsdom has no layout: the chips after the first one fold into a count
    view.rerender(
      <HighlightByEditor value={'role' as unknown as string[]} onChange={vi.fn()} context={context} item={item} />
    );
    expect(screen.queryByText('role')).toBeNull();
  });

  const setupEditor = (value: string[] = []) => {
    // the menu of MultiCombobox watches its items; jsdom has no IntersectionObserver
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: () => ({ width: 40 }),
    } as unknown as CanvasRenderingContext2D);
    const svg =
      '<svg><g data-cell-id="0"><g data-cell-id="1">' +
      '<g data-cell-id="a" data-meta-rack="r1" data-meta-role="leaf"><rect/></g></g></g></svg>';
    const context = { data: [], options: { diagram: { svg } } } as unknown as StandardEditorContext<Options>;
    const onChange = vi.fn();
    const item = { id: 'highlightBy', name: 'Highlight by' } as never;
    render(
      <HighlightByEditor id="option-highlight-by" value={value} onChange={onChange} context={context} item={item} />
    );
    return { onChange, input: screen.getByRole('combobox') };
  };

  it('the input has the id of the option, so the label of the options pane names it', () => {
    const { input } = setupEditor();
    expect(input.id).toBe('option-highlight-by');
  });

  it('the input has the name of the option also without the label of the options pane (Grafana 12.3 drops the id)', () => {
    setupEditor();
    expect(screen.getByRole('combobox', { name: 'Highlight by' })).toBeTruthy();
  });

  // Picking an attribute, a typed scoped path and an invalid entry are e2e checks (tests/highlight-by.spec.ts):
  // the menu of MultiCombobox is a virtual list, and in jsdom it renders no item.
});
