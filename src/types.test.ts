import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS, migrateOptions, withDefaults, type Options } from './types';

describe('withDefaults', () => {
  it('loads old saved options without problems, hover and legend', () => {
    // An older version saved only these keys, and some removed ones.
    const saved = {
      diagram: { xml: '<mxfile/>', svg: '<svg/>', hash: 'h', updatedAt: '' },
      zoom: { mode: 'original', percent: 100, wheel: true, pan: false },
      linkWidth: { min: 1, max: 6 },
      editorUrl: 'https://embed.diagrams.net',
      rules: [],
    } as Options;
    const opts = withDefaults(saved);
    expect(opts.problems).toEqual(DEFAULT_OPTIONS.problems);
    expect(opts.hover).toEqual(DEFAULT_OPTIONS.hover);
    expect(opts.legend).toEqual(DEFAULT_OPTIONS.legend);
    // the saved groups win; a key the old version did not save takes its default
    expect(opts.zoom).toEqual({
      mode: 'original',
      percent: 100,
      wheel: true,
      pan: false,
      align: 'top',
      controls: true,
    });
    expect(opts.linkWidth).toEqual({ ...DEFAULT_OPTIONS.linkWidth, min: 1, max: 6, mode: 'load' });
    // other keys go through unchanged
    expect(opts.diagram).toBe(saved.diagram);
    expect(opts.rules).toBe(saved.rules);
    expect((opts as unknown as Record<string, unknown>).editorUrl).toBe('https://embed.diagrams.net');
  });

  it('fills the missing keys of a saved group and keeps the saved ones', () => {
    const opts = withDefaults({
      zoom: DEFAULT_OPTIONS.zoom,
      linkWidth: DEFAULT_OPTIONS.linkWidth,
      legend: { corner: 'top-left' } as Options['legend'],
      summary: { maxRows: 0 },
      hover: { kinds: ['canvas'] },
    });
    expect(opts.legend).toEqual({ ...DEFAULT_OPTIONS.legend, corner: 'top-left' });
    // saved summary.maxRows 0 reads as problems.show false; any other value reads as true
    expect(opts.problems.show).toBe(false);
    expect(withDefaults({ summary: { maxRows: 3 } } as Options).problems.show).toBe(true);
    expect(withDefaults({ summary: { maxRows: 1 } } as Options).problems.show).toBe(true);
    // explicit problems.show wins over saved summary.maxRows
    expect(withDefaults({ summary: { maxRows: 0 }, problems: { show: true } } as Options).problems.show).toBe(true);
    expect(withDefaults({ summary: { maxRows: 3 }, problems: { show: false } } as Options).problems.show).toBe(false);
    expect(opts.hover.kinds).toEqual(['canvas']);
    // the hover focus is on unless a saved panel turns it off
    expect(opts.hover.focus).toBe('on');
    // a panel saved before the Shift modes: true is on, false is off
    expect(withDefaults({ hover: { kinds: ['link'], focus: false } } as Options).hover.focus).toBe('off');
    expect(withDefaults({ hover: { kinds: ['link'], focus: true } } as Options).hover.focus).toBe('on');
    // the earlier mode With Shift (the dim only while Shift is held) is now Off
    expect(withDefaults({ hover: { kinds: ['link'], focus: 'shift' } } as Options).hover.focus).toBe('off');
    expect(migrateOptions({ hover: { kinds: ['link'], focus: false } } as Options).hover).toEqual({
      kinds: ['link'],
      focus: 'off',
    });
    expect(migrateOptions({ hover: { kinds: ['link'], focus: 'shift' } } as Options).hover?.focus).toBe('off');
    // migrateOptions turns saved summary.maxRows into problems.show
    expect(migrateOptions({ summary: { maxRows: 0 } } as Options)).toEqual({ problems: { show: false } });
    expect(migrateOptions({ summary: { maxRows: 3 } } as Options)).toEqual({ problems: { show: true } });
    const saved = { hover: { kinds: ['link'], focus: 'off' } } as Options;
    expect(migrateOptions(saved)).toBe(saved);
    expect(migrateOptions(undefined)).toEqual({});
  });

  it('loads saved options with no zoom and no link width', () => {
    const opts = withDefaults({} as Options);
    expect(opts.zoom).toEqual(DEFAULT_OPTIONS.zoom);
    expect(opts.linkWidth).toEqual(DEFAULT_OPTIONS.linkWidth);
    expect(opts.drawBeforeData).toBe(true);
  });

  it('defaults drawBeforeData to true when missing or undefined and keeps false', () => {
    expect(withDefaults({ drawBeforeData: undefined } as Options).drawBeforeData).toBe(true);
    expect(withDefaults({ drawBeforeData: false } as Options).drawBeforeData).toBe(false);
    expect(withDefaults({ drawBeforeData: true } as Options).drawBeforeData).toBe(true);
    expect(withDefaults({ zoom: { ...DEFAULT_OPTIONS.zoom, controls: false } } as Options).zoom.controls).toBe(false);
  });
});
