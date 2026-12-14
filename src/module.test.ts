import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPanelOptionsWithDefaults } from '@grafana/data';
import type { Options } from './types';
import { iconChoices, type IconChoices } from './options/IconRadioEditor';
import { fakeDashboard, setSceneContext } from './stage/testScene';

// @grafana/ui reads matchMedia (uPlot) and localStorage (logger) when it loads.
vi.hoisted(() => {
  if (!window.localStorage) {
    const store = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
  }
  window.matchMedia =
    window.matchMedia ?? ((() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never);
});

const { plugin } = await import('./module');

interface Item {
  kind: string;
  path: string;
  name: string;
  category?: string[];
  description?: string;
  defaultValue?: unknown;
  showIf?: (options: Options) => boolean;
  editor?: React.ComponentType<{ value: unknown; onChange: (v: unknown) => void; context: object; item: object }>;
}

/** Record the add* calls of the options builder: the real builder needs the Grafana editor registry. */
function option(path: string) {
  const items: Item[] = [];
  const builder: object = new Proxy(
    {},
    { get: (_, kind: string) => (config: Omit<Item, 'kind'>) => (items.push({ kind, ...config }), builder) }
  );
  plugin.getPanelOptionsSupplier()(builder as never, { data: [] });
  return items.find((item) => item.path === path);
}

describe('Minimum scale option', () => {
  it('is a number input that is off by default', () => {
    const item = option('zoom.minScale');
    expect(item?.name).toBe('Minimum scale');
    expect(item?.kind).toBe('addNumberInput');
    expect(item?.defaultValue).toBe(0);
    expect(item?.description).toBe('Do not shrink below this scale in Fit modes; the panel scrolls instead. 1 = 100%.');
  });
  it('shows for Fit and Fit width only', () => {
    const showIf = option('zoom.minScale')!.showIf!;
    const zoom = (mode: Options['zoom']['mode']) => ({ zoom: { mode } }) as Options;
    expect(showIf(zoom('fit'))).toBe(true);
    expect(showIf(zoom('fit-width'))).toBe(true);
    expect(showIf(zoom('original'))).toBe(false);
    expect(showIf(zoom('custom'))).toBe(false);
  });
});

describe('Zoom buttons option', () => {
  it('is a boolean switch in View that is on by default', () => {
    const item = option('zoom.controls');
    expect(item?.name).toBe('Zoom buttons');
    expect(item?.kind).toBe('addBooleanSwitch');
    expect(item?.category).toEqual(['View']);
    expect(item?.defaultValue).toBe(true);
  });
});

describe('Build id option', () => {
  const saved = {
    build: 'build-1',
    config: { version: 4, classes: {}, overrides: {} },
    diagram: { xml: '<mxfile/>', svg: '<svg/>', hash: 'h', updatedAt: '2026-10-29T00:00:00Z' },
  } as Partial<Options>;
  it('migrates a boolean Hover focus to its mode, keeps every other key, and runs for a boolean only', () => {
    const legacy = { ...saved, hover: { kinds: ['link'], focus: true } };
    expect(plugin.onPanelMigration!({ options: legacy } as never)).toEqual({
      ...legacy,
      hover: { kinds: ['link'], focus: 'on' },
    });
    expect(plugin.onPanelMigration!({ options: saved } as never)).toBe(saved);
    expect(plugin.shouldMigrate!({ options: legacy } as never)).toBe(true);
    expect(plugin.shouldMigrate!({ options: saved } as never)).toBe(false);
  });
  it('keeps options.build through the defaults', () => {
    // the defaults step of Grafana; the stub has no option editors, which this test does not need
    const { options } = getPanelOptionsWithDefaults({
      plugin: { defaults: { zoom: { mode: 'fit' } }, fieldConfigDefaults: { defaults: {}, overrides: [] } } as never,
      currentOptions: saved as Record<string, unknown>,
      currentFieldConfig: { defaults: {}, overrides: [] },
      isAfterPluginChange: false,
    });
    expect(options).toMatchObject(saved);
  });
  it('keeps options.build when the custom editor of the plugin changes an option: it gives only its own value', async () => {
    const onOptionsChange = vi.fn();
    const item = option('diagram')!;
    const Editor = item.editor!;
    // as Grafana: the editor gives the value of its path, the panel editor sets that path on a copy of the options
    // and gives onOptionsChange the whole object
    const onChange = (value: unknown) => onOptionsChange({ ...saved, [item.path]: value });
    render(
      React.createElement(Editor, { value: saved.diagram, onChange, context: { data: [], options: saved }, item })
    );
    // the editor comes from a lazy chunk
    fireEvent.click(await screen.findByText('Clear'));
    expect(onOptionsChange).toHaveBeenCalledTimes(1);
    expect(onOptionsChange.mock.calls[0][0]).toEqual({ build: 'build-1', config: saved.config, diagram: undefined });
  });
});

describe('Legend options', () => {
  it('shows the legend in the bottom-right corner by default, with no limit on the blocks', () => {
    expect(option('legend.show')).toMatchObject({ kind: 'addBooleanSwitch', defaultValue: true });
    expect(option('legend.corner')).toMatchObject({ kind: 'addCustomEditor', defaultValue: 'bottom-right' });
    // 1.3.0 removed "Maximum scales": the legend shows all blocks and scrolls
    expect(option('legend.maxBlocks')).toBeUndefined();
    expect(option('legend.collapsed')).toMatchObject({ kind: 'addBooleanSwitch', defaultValue: true });
    expect(option('legend.collapsed')?.showIf?.({ legend: { show: false } } as Options)).toBe(false);
    expect(option('legend.corner')?.showIf?.({ legend: { show: false } } as Options)).toBe(false);
  });
});

describe('Last data timestamp option', () => {
  it('is a Legend switch that is on by default and shows also without the legend', () => {
    expect(option('legend.timestamp')).toMatchObject({
      kind: 'addBooleanSwitch',
      name: 'Show last data timestamp',
      category: ['Legend'],
      defaultValue: true,
    });
    expect(option('legend.timestamp')?.showIf).toBeUndefined();
  });
});

describe('Show problems option', () => {
  it('is a View switch that is on by default and replaces Status summary rows', () => {
    expect(option('summary.maxRows')).toBeUndefined();
    expect(option('problems.show')).toMatchObject({
      kind: 'addBooleanSwitch',
      name: 'Show problems',
      category: ['View'],
      defaultValue: true,
    });
    expect(plugin.shouldMigrate!({ options: { summary: { maxRows: 0 } } } as never)).toBe(true);
    expect(plugin.onPanelMigration!({ options: { summary: { maxRows: 0 } } } as never)).toEqual({
      problems: { show: false },
    });
    expect(plugin.onPanelMigration!({ options: { summary: { maxRows: 3 } } } as never)).toEqual({
      problems: { show: true },
    });
  });
});

describe('Draw before data option', () => {
  it('is a View switch that is on by default', () => {
    expect(option('drawBeforeData')).toMatchObject({
      kind: 'addBooleanSwitch',
      name: 'Draw before data',
      description: 'Draw the diagram with grey cells before the first query result (best-effort).',
      category: ['View'],
      defaultValue: true,
    });
    expect(option('drawBeforeData')?.showIf).toBeUndefined();
  });
});

describe('Highlight by option', () => {
  it('is a View option with an empty list by default; a saved panel without it needs no migration', () => {
    expect(option('highlightBy')).toMatchObject({
      kind: 'addCustomEditor',
      name: 'Highlight by',
      category: ['View'],
      defaultValue: [],
    });
    const saved = { zoom: { mode: 'fit' }, hover: { kinds: ['node'], focus: 'on' }, problems: { show: true } };
    expect(plugin.shouldMigrate!({ options: saved } as never)).toBe(false);
    expect(plugin.shouldMigrate!({ options: { ...saved, highlightBy: ['site/room/rack'] } } as never)).toBe(false);
  });
});

describe('Compact icon options', () => {
  /** Renders the editor of an option (a lazy chunk) and gives its radio buttons. */
  async function radios(path: string, value: string) {
    const item = option(path)!;
    const onChange = vi.fn();
    const view = render(
      React.createElement(item.editor!, { value, onChange, context: {}, item: item as unknown as object })
    );
    return { item, onChange, view, radios: await screen.findAllByRole('radio') };
  }
  /** The buttons that the settings of the option name in the chunk. */
  const settings = (path: string) =>
    iconChoices((option(path) as Item & { settings: { choices: IconChoices } }).settings.choices);

  it('Zoom is a row of icons with a tooltip and a label each; the saved values do not change', async () => {
    expect(option('zoom.mode')).toMatchObject({ kind: 'addCustomEditor', defaultValue: 'fit', category: ['View'] });
    const { radios: buttons, onChange, view } = await radios('zoom.mode', 'fit');
    expect(screen.getByRole('radiogroup', { name: 'Zoom' })).toBeTruthy();
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Fit', 'Fit width', 'Original', 'Custom']);
    expect(settings('zoom.mode').options.map((o) => o.value)).toEqual(['fit', 'fit-width', 'original', 'custom']);
    // the tooltip is the description; the native title of the label shows it too
    expect(settings('zoom.mode').options.every((o) => /^\w[\w ]*: /.test(o.description))).toBe(true);
    expect(view.container.querySelector('label')!.title).toBe('Fit: the whole diagram fits in the panel');
    // icons, no text
    expect(view.container.textContent!.trim()).toBe('');
    fireEvent.click(screen.getByRole('radio', { name: 'Fit width' }));
    expect(onChange).toHaveBeenCalledWith('fit-width');
  });

  it('Align is a row of icons with a tooltip and a label each; the saved values do not change', async () => {
    expect(option('zoom.align')).toMatchObject({ kind: 'addCustomEditor', defaultValue: 'top' });
    expect(option('zoom.align')?.showIf?.({ zoom: { mode: 'fit-width' } } as Options)).toBe(false);
    const { radios: buttons, onChange } = await radios('zoom.align', 'top');
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Top', 'Center']);
    expect(settings('zoom.align').options.map((o) => o.value)).toEqual(['top', 'center']);
    fireEvent.click(screen.getByRole('radio', { name: 'Center' }));
    expect(onChange).toHaveBeenCalledWith('center');
  });

  it('Corner is a picker of the four corners that saves the same values', async () => {
    const { radios: buttons, onChange } = await radios('legend.corner', 'bottom-right');
    expect(screen.getByRole('radiogroup', { name: 'Legend corner' })).toBeTruthy();
    expect(buttons.map((c) => c.getAttribute('aria-label'))).toEqual([
      'Top left',
      'Top right',
      'Bottom left',
      'Bottom right',
    ]);
    expect(screen.getByRole('radio', { name: 'Bottom right' })).toHaveProperty('checked', true);
    fireEvent.click(screen.getByRole('radio', { name: 'Top left' }));
    expect(onChange).toHaveBeenCalledWith('top-left');
  });
});

describe('Draw before data trigger', () => {
  const legacy = { hover: { kinds: ['link'], focus: true } };
  const current = { hover: { kinds: ['link'], focus: 'on' } };
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.advanceTimersByTime(2000);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    delete (window as { __grafanaSceneContext?: unknown }).__grafanaSceneContext;
  });

  it('opens the gate from both migration callbacks, which return the same values as before', () => {
    // the check: scenes call it when the saved plugin version is the current one
    for (const [options, migrate] of [
      [legacy, true],
      [current, false],
    ] as const) {
      const { root, panel, transformer } = fakeDashboard(structuredClone(options));
      setSceneContext(root);
      expect(plugin.shouldMigrate!({ options: panel.state.options } as never)).toBe(migrate);
      expect(panel.renders).toBe(1);
      expect(transformer.isDataReadyToDisplay()).toBe(true);
    }
    // the handler: scenes call it, and not the check, when the saved plugin version differs
    const { root, panel } = fakeDashboard(structuredClone(current));
    setSceneContext(root);
    expect(plugin.onPanelMigration!({ options: panel.state.options } as never)).toBe(panel.state.options);
    expect(panel.renders).toBe(1);
  });

  it('keeps the return values when the scene read throws', () => {
    Object.defineProperty(window, '__grafanaSceneContext', {
      configurable: true,
      get() {
        throw new Error('scene');
      },
    });
    expect(plugin.shouldMigrate!({ options: structuredClone(legacy) } as never)).toBe(true);
    expect(plugin.shouldMigrate!({ options: structuredClone(current) } as never)).toBe(false);
    expect(plugin.onPanelMigration!({ options: structuredClone(legacy) } as never)).toEqual(current);
  });
});
