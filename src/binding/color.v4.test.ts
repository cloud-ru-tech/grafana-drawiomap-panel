import { createTheme } from '@grafana/data';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STALE_COLOR,
  linkStatusPaint,
  noDataColor,
  panelStaleColor,
  statusColor,
  statusPaint,
  statusPaintV4,
  statusPalette,
} from './color';
import { okHalf } from './halfTestKit';
import type { StatusV4 } from './statusV4';

const themes = [
  ['dark', createTheme({ colors: { mode: 'dark' } })],
  ['light', createTheme({ colors: { mode: 'light' } })],
] as const;

const status = (over: Partial<StatusV4>): StatusV4 => ({ state: 'normal', severity: 'normal', refId: 'up', ...over });

describe.each(themes)('statusPaintV4, %s theme', (_, theme) => {
  it('paints the exact colour of the value: magenta / Offline paints magenta', () => {
    const magenta = theme.visualization.getColorByName('magenta');
    expect(statusPaintV4(status({ color: magenta, text: 'Offline' }), theme)).toBe(magenta);
  });
  it('paints each value state with its colour, normal included', () => {
    expect(statusPaintV4(status({ color: '#73bf69', text: 'Up' }), theme)).toBe('#73bf69');
    expect(statusPaintV4(status({ state: 'critical', severity: 'critical', color: '#0000ff' }), theme)).toBe('#0000ff');
  });
  it('paints nothing for transparent: the cell keeps its drawn colour', () => {
    for (const color of ['transparent', theme.visualization.getColorByName('transparent'), 'rgba(255, 255, 255, 0)']) {
      expect(statusPaintV4(status({ color, text: 'Up' }), theme)).toBeNull();
    }
  });
  it('keeps the no-data grey for missing and the default Stale colour (grey) for stale', () => {
    expect(statusPaintV4(status({ state: 'missing', severity: 'missing', text: '–' }), theme)).toBe(noDataColor(theme));
    expect(statusPaintV4(status({ state: 'stale', color: '#73bf69' }), theme)).toBe(DEFAULT_STALE_COLOR);
  });
  it('paints stale with the Stale colour of the panel, and only stale', () => {
    expect(statusPaintV4(status({ state: 'stale', color: '#73bf69' }), theme, '#123456')).toBe('#123456');
    expect(statusColor({ state: 'stale' }, theme, '#123456')).toBe('#123456');
    expect(statusColor({ state: 'warning' }, theme, '#123456')).toBe(theme.visualization.getColorByName('orange'));
    expect(statusPaintV4(status({ state: 'missing', severity: 'missing', text: '–' }), theme, '#123456')).toBe(
      noDataColor(theme)
    );
    // a new Stale colour is a new palette: the applier paints every cell again
    expect(statusPalette(theme, '#123456')).not.toBe(statusPalette(theme));
  });
  it('a down with no value colour (missing: down) takes the theme red; a normal with no colour paints nothing', () => {
    expect(statusPaintV4(status({ state: 'down', severity: 'down', text: '–' }), theme)).toBe(
      statusColor({ state: 'down' }, theme)
    );
    expect(statusPaintV4(status({}), theme)).toBeNull();
  });
});

describe('statusPaint and linkStatusPaint read a v4 status', () => {
  const theme = createTheme();
  it('statusPaint paints the colour of the value; a status with no value colour takes the theme rule', () => {
    expect(statusPaint(status({ color: '#0000ff' }), theme)).toBe('#0000ff');
    expect(statusPaint(status({ color: 'transparent' }), theme)).toBeUndefined();
    expect(statusPaint({ state: 'normal', severity: 'normal', refId: 'up' }, theme)).toBeUndefined();
    expect(statusPaint({ state: 'down', severity: 'down', refId: 'up' }, theme)).toBe(
      statusColor({ state: 'down' }, theme)
    );
  });
  it('a missing v4 status on a link with halves paints nothing; on a link with no halves it paints grey', () => {
    const missing = status({ state: 'missing', severity: 'missing', text: '–' });
    const half = okHalf();
    expect(linkStatusPaint({ link: { a2b: half }, statusView: missing }, theme)).toBeUndefined();
    expect(linkStatusPaint({ statusView: missing }, theme)).toBe(noDataColor(theme));
  });
  it.each([
    ['#ff00ff', 'Offline'],
    ['#73bf69', 'Up'],
  ])('a normal v4 status paints %s / %s over the halves', (color, text) => {
    const half = okHalf();
    const view = status({ color, text });
    expect(linkStatusPaint({ link: { a2b: half }, statusView: view }, theme)).toBe(color);
    expect(linkStatusPaint({ link: { b2a: half }, statusView: view }, theme)).toBe(color);
    expect(linkStatusPaint({ statusView: view }, theme)).toBe(color);
  });
  it('a transparent or a normal status with no colour leaves the halves; a critical status paints its colour', () => {
    const half = okHalf();
    expect(
      linkStatusPaint({ link: { a2b: half }, statusView: status({ color: 'transparent' }) }, theme)
    ).toBeUndefined();
    expect(
      linkStatusPaint({ link: { a2b: half }, statusView: { state: 'normal', severity: 'normal', refId: 'up' } }, theme)
    ).toBeUndefined();
    const offline = status({ state: 'critical', severity: 'critical', color: '#0000ff', text: 'Offline' });
    expect(linkStatusPaint({ link: { b2a: half }, statusView: offline }, theme)).toBe('#0000ff');
  });
});

describe('panelStaleColor', () => {
  const theme = createTheme();
  const grey = DEFAULT_STALE_COLOR;
  it('resolves a colour name of the theme and keeps a plain colour', () => {
    expect(panelStaleColor(theme, 'blue')).toBe(theme.visualization.getColorByName('blue'));
    expect(panelStaleColor(theme, '#123456')).toBe('#123456');
  });
  it('gives the default grey for an empty, absent or transparent value: a stale element stays visible', () => {
    for (const v of ['', '  ', undefined, null, 'transparent', 'rgba(0, 0, 0, 0)']) {
      expect(panelStaleColor(theme, v)).toBe(grey);
    }
  });
  it('gives the default grey for a value that the browser does not know as a colour', () => {
    const supports = vi.fn((_p: string, v: string) => v !== 'notacolour');
    vi.stubGlobal('CSS', { supports });
    try {
      expect(panelStaleColor(theme, 'notacolour')).toBe(grey);
      expect(panelStaleColor(theme, '#123456')).toBe('#123456');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
