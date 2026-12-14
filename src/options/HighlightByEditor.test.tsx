import React from 'react';
import type { StandardEditorContext } from '@grafana/data';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { diagramAttrNames, HighlightByEditor, nextEntries } from './HighlightByEditor';
import type { Options } from '../types';

describe('diagramAttrNames', () => {
  it('gives the cell attribute names of the svg that are not reserved, in lower case, once, sorted', () => {
    const svg =
      '<svg><g data-cell-id="0" data-meta-pg-schema="1" data-meta-site="lab"></g>' +
      '<g data-cell-id="a" data-meta-label="a" data-meta-Rack="r1" data-meta-role="leaf" data-meta-pg-kind="node"></g>' +
      '<g data-cell-id="b" data-meta-rack="r2" data-meta-xmlns="x" data-meta-id="b"></g></svg>';
    expect(diagramAttrNames(svg)).toEqual(['rack', 'role', 'site']);
    expect(diagramAttrNames(undefined)).toEqual([]);
  });
});

describe('nextEntries', () => {
  it('saves the canonical text of each entry once, in order', () => {
    expect(nextEntries([' Rack ', 'Site / Room / rack', 'rack'])).toEqual({ entries: ['rack', 'site/room/rack'] });
  });
  it('refuses a text that is not a valid entry', () => {
    expect(nextEntries(['rack', 'pg-kind'])).toEqual({
      error: '"pg-kind": pg-kind: The name pg-kind is reserved. The panel or draw.io owns it.',
    });
    expect(nextEntries(['site//rack'])).toHaveProperty('error');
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
});
