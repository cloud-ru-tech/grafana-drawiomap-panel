import React, { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createTheme, dateTime, FieldType, type TimeRange } from '@grafana/data';
import { ChartHover, formatSample, type HoverSeries } from './ChartHover';
import type { HistoryModel } from '../query/frames';

const counts = vi.hoisted(() => ({ table: 0 }));
vi.mock('@grafana/ui', () => ({
  useTheme2: () => createTheme(),
  useStyles2: (fn: (theme: ReturnType<typeof createTheme>) => unknown) => fn(createTheme()),
  SeriesTable: ({ timestamp, series }: any) => {
    counts.table++;
    return (
      <div>
        <span data-testid="time">{timestamp}</span>
        {series.map((s: any) => (
          <p key={s.label} data-testid="series" data-color={s.color}>
            {s.label}={s.value}
          </p>
        ))}
      </div>
    );
  },
}));

// a manual animation-frame queue: a pointer move must not wait for a frame (the tests check that none is queued)
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
const flushFrame = () =>
  act(() => {
    const due = [...frames.values()];
    frames = new Map();
    due.forEach((cb) => cb(0));
  });
beforeEach(() => {
  frames = new Map();
  nextFrame = 1;
  counts.table = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(nextFrame, cb);
    return nextFrame++;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  // jsdom has no ResizeObserver: with this stub the tooltip box takes the observer path and queues no frames of
  // its own. Like the browser, it reports the box once it observes it: the portal host is in the document then. The
  // real portal lifecycle is tested in TooltipBox.test.tsx.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly report: () => void) {}
      observe() {
        this.report();
      }
      unobserve() {}
      disconnect() {}
    }
  );
});
afterEach(() => vi.unstubAllGlobals());

const timeRange: TimeRange = { from: dateTime(0), to: dateTime(100), raw: { from: dateTime(0), to: dateTime(100) } };
const history = (values: Array<number | null>, unit = 'bps', decimals?: number): HistoryModel => ({
  state: 'ready',
  field: { name: 'v', type: FieldType.number, config: { unit, decimals }, values },
  timeField: { name: 'Time', type: FieldType.time, config: {}, values: [0, 50, 100] },
  timestamps: [0, 50, 100],
  values,
});
const series = (...h: HistoryModel[]): HoverSeries[] =>
  h.map((history, i) => ({ name: i ? 'down' : 'up', color: i ? '#00f' : '#f00', history }));

// the jsdom box has no size: give the wrapper 100 px
const hover = (clientX: number, pointerType = 'mouse') => {
  const el = screen.getByTestId('dmap-chart-hover');
  el.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 20, right: 100, bottom: 20 }) as DOMRect;
  fireEvent.pointerMove(el, { clientX, clientY: 5, pointerType });
  flushFrame();
  return el;
};

describe('ChartHover', () => {
  it('renders only the chart when the card is not pinned', () => {
    render(
      <ChartHover enabled={false} series={series(history([1, 2, 3]))} timeRange={timeRange}>
        <i data-testid="chart" />
      </ChartHover>
    );
    expect(screen.getByTestId('chart')).toBeTruthy();
    expect(screen.queryByTestId('dmap-chart-hover')).toBeNull();
    expect(screen.queryByTestId('dmap-chart-tooltip')).toBeNull();
  });

  it('shows no tooltip before the pointer is on the chart, then crosshair and values when pinned', () => {
    render(
      <ChartHover enabled series={series(history([1000, 2000, 3000]))} timeRange={timeRange} timeZone="browser">
        <i />
      </ChartHover>
    );
    expect(screen.queryByTestId('dmap-chart-tooltip')).toBeNull();
    hover(60);
    expect(screen.getByTestId('time').textContent).toMatch(/^19(69-12-31|70-01-01) \d\d:\d\d:\d\d$/);
    expect(screen.getByTestId('series').textContent).toBe('up=2 kb/s');
    expect(screen.getByTestId('dmap-chart-crosshair').style.left).toBe('50%');
    fireEvent.pointerLeave(screen.getByTestId('dmap-chart-hover'), { pointerType: 'mouse' });
    expect(screen.queryByTestId('dmap-chart-tooltip')).toBeNull();
  });

  it('shows both directions of a combined row in one tooltip, each in its colour', () => {
    render(
      <ChartHover
        enabled
        series={series(history([1, 2, 3], 'short'), history([4, 5, 6], 'short'))}
        timeRange={timeRange}
      >
        <i />
      </ChartHover>
    );
    hover(100);
    const rows = screen.getAllByTestId('series');
    expect(rows.map((r) => r.textContent)).toEqual(['up=3', 'down=6']);
    expect(rows.map((r) => r.getAttribute('data-color'))).toEqual(['#f00', '#00f']);
    expect(screen.getAllByTestId('time')).toHaveLength(1);
  });

  it('shows a dash for a gap', () => {
    render(
      <ChartHover enabled series={series(history([1, null, 3], 'short'))} timeRange={timeRange}>
        <i />
      </ChartHover>
    );
    hover(50);
    expect(screen.getByTestId('series').textContent).toBe('up=–');
  });

  it('shows the tooltip on touch and keeps it after the finger lifts', () => {
    render(
      <ChartHover enabled series={series(history([1, 2, 3], 'short'))} timeRange={timeRange}>
        <i />
      </ChartHover>
    );
    const el = hover(0, 'touch');
    fireEvent.pointerLeave(el, { pointerType: 'touch' });
    expect(screen.getByTestId('series').textContent).toBe('up=1');
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('dmap-chart-tooltip')).toBeNull();
  });

  it('does not stop a click', () => {
    const onClick = vi.fn();
    render(
      <div onClick={onClick}>
        <ChartHover enabled series={series(history([1, 2, 3]))} timeRange={timeRange}>
          <i data-testid="chart" />
        </ChartHover>
      </div>
    );
    fireEvent.click(screen.getByTestId('chart'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('ChartHover keyboard, alignment, width', () => {
  const pair = () =>
    series(history([1, 2, 3], 'short'), { ...history([4, 5, 6], 'short'), timestamps: [0, 60, 100] } as HistoryModel);
  it('renders the tooltip in a plugin host in the body, which the frontend sandbox gives to the plugin', () => {
    render(
      <ChartHover enabled series={series(history([1, 2, 3], 'short'))} timeRange={timeRange}>
        <i />
      </ChartHover>
    );
    hover(50);
    const host = screen.getByTestId('dmap-chart-tooltip').closest('[data-plugin-sandbox]');
    expect(host?.parentElement).toBe(document.body);
  });
  it('gives the wrapper the width of the chart', () => {
    render(
      <ChartHover enabled series={series(history([1, 2, 3]))} timeRange={timeRange} width={264}>
        <i />
      </ChartHover>
    );
    expect(screen.getByTestId('dmap-chart-hover').style.width).toBe('264px');
  });
  it('shows one time for a combined row and a dash for a series without a sample there', () => {
    render(
      <ChartHover enabled series={pair()} timeRange={timeRange}>
        <i />
      </ChartHover>
    );
    hover(52); // the nearest time is 50 (up only), the down series has 60
    expect(screen.getAllByTestId('series').map((r) => r.textContent)).toEqual(['up=2', 'down=–']);
    hover(58); // 60 is nearest: down only
    expect(screen.getAllByTestId('series').map((r) => r.textContent)).toEqual(['up=–', 'down=5']);
  });
  it('is focusable and the arrow keys move the sample, Escape hides', () => {
    render(
      <ChartHover enabled series={series(history([1, 2, 3], 'short'))} timeRange={timeRange} label="Traffic">
        <i />
      </ChartHover>
    );
    const el = screen.getByTestId('dmap-chart-hover');
    el.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 20, right: 100, bottom: 20 }) as DOMRect;
    expect(el.tabIndex).toBe(0);
    expect(el.getAttribute('aria-label')).toContain('Traffic');
    expect(screen.queryByTestId('dmap-chart-tooltip')).toBeNull();
    fireEvent.keyDown(el, { key: 'ArrowLeft' });
    expect(screen.getByTestId('series').textContent).toBe('up=3');
    fireEvent.keyDown(el, { key: 'ArrowLeft' });
    expect(screen.getByTestId('series').textContent).toBe('up=2');
    fireEvent.keyDown(el, { key: 'ArrowRight' });
    fireEvent.keyDown(el, { key: 'ArrowRight' });
    expect(screen.getByTestId('series').textContent).toBe('up=3');
    expect(el.getAttribute('data-tooltip-open')).toBe('true');
    fireEvent.keyDown(el, { key: 'Escape' });
    expect(screen.queryByTestId('dmap-chart-tooltip')).toBeNull();
  });
  it('linked: no Tab stop; a press, a pressed drag and a touch take no sample, a mouse or pen hover does', () => {
    render(
      <ChartHover enabled linked series={series(history([1, 2, 3], 'short'))} timeRange={timeRange} label="Traffic">
        <i />
      </ChartHover>
    );
    const el = screen.getByTestId('dmap-chart-hover');
    el.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 20, right: 100, bottom: 20 }) as DOMRect;
    expect(el.hasAttribute('tabindex')).toBe(false);
    expect(el.getAttribute('role')).toBeNull();
    fireEvent.pointerDown(el, { clientX: 90, pointerType: 'mouse', buttons: 1 });
    fireEvent.pointerMove(el, { clientX: 95, pointerType: 'mouse', buttons: 1 });
    fireEvent.pointerMove(el, { clientX: 95, pointerType: 'touch' });
    flushFrame();
    expect(screen.queryByTestId('dmap-chart-tooltip')).toBeNull();
    fireEvent.pointerMove(el, { clientX: 95, pointerType: 'pen', buttons: 0 });
    flushFrame();
    expect(screen.getByTestId('dmap-chart-tooltip')).toBeTruthy();
  });
});

describe('ChartHover cost while scrubbing', () => {
  const box = (el: HTMLElement) => {
    el.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 20, right: 100, bottom: 20 }) as DOMRect;
    return el;
  };
  const mount = (child: React.ReactNode = <i />) => {
    render(
      <ChartHover enabled series={series(history([1, 2, 3], 'short'))} timeRange={timeRange}>
        {child}
      </ChartHover>
    );
    return box(screen.getByTestId('dmap-chart-hover'));
  };
  const move = (el: HTMLElement, x: number) =>
    fireEvent.pointerMove(el, { clientX: x, clientY: 5, pointerType: 'mouse' });

  it('the first move of a frame renders its sample in the same event (Safari: values trailed the pointer)', () => {
    const el = mount();
    move(el, 10);
    expect(screen.getByTestId('series').textContent).toBe('up=1');
    flushFrame();
    move(el, 49);
    expect(screen.getByTestId('series').textContent).toBe('up=2'); // x=49: nearest sample is 50
  });

  it('50 moves in one frame render the first at once and the last at the frame, nothing between', () => {
    const el = mount();
    for (let x = 0; x < 50; x++) {
      move(el, x);
    }
    expect(counts.table).toBe(1);
    expect(screen.getByTestId('series').textContent).toBe('up=1');
    flushFrame();
    expect(counts.table).toBe(2);
    expect(screen.getByTestId('series').textContent).toBe('up=2');
  });

  it('a move back over the same sample right after a leave shows the tooltip again', () => {
    const el = mount();
    move(el, 10);
    flushFrame();
    fireEvent.pointerLeave(el, { pointerType: 'mouse' });
    move(el, 10);
    expect(screen.getByTestId('series').textContent).toBe('up=1');
  });

  it('moves inside the same sample do not render again', () => {
    const el = mount();
    move(el, 40);
    flushFrame();
    const before = counts.table;
    for (let x = 41; x < 60; x++) {
      move(el, x);
      flushFrame();
    }
    expect(counts.table).toBe(before);
    move(el, 90);
    flushFrame();
    expect(counts.table).toBe(before + 1);
    expect(screen.getByTestId('series').textContent).toBe('up=3');
  });

  it('does not render the chart child while scrubbing', () => {
    let renders = 0;
    const Chart = () => {
      renders++;
      return <i />;
    };
    const el = mount(<Chart />);
    expect(renders).toBe(1);
    for (const x of [0, 30, 60, 90, 10]) {
      move(el, x);
      flushFrame();
    }
    expect(renders).toBe(1);
  });

  it('the pointer leaving removes the tooltip at once', () => {
    const el = mount();
    move(el, 10);
    expect(screen.getByTestId('dmap-chart-tooltip')).toBeTruthy();
    fireEvent.pointerLeave(el, { pointerType: 'mouse' });
    expect(screen.queryByTestId('dmap-chart-tooltip')).toBeNull();
  });

  it('a move noted in a frame does not show after the pointer left', () => {
    const el = mount();
    move(el, 10);
    move(el, 90);
    fireEvent.pointerLeave(el, { pointerType: 'mouse' });
    flushFrame();
    expect(screen.queryByTestId('dmap-chart-tooltip')).toBeNull();
  });

  it('keyboard updates at once, without a frame', () => {
    const el = mount();
    fireEvent.keyDown(el, { key: 'ArrowLeft' });
    expect(screen.getByTestId('series').textContent).toBe('up=3');
    expect(frames.size).toBe(0);
  });

  // The tooltip box places itself with a style write in its layout effect, not with a state write: a sample
  // change is one commit of the hover tree, and the box has no transition that would trail the pointer.
  const profiled = () => {
    const commits: string[] = [];
    render(
      <Profiler id="hover" onRender={(_id, phase) => commits.push(phase)}>
        <ChartHover enabled series={series(history([1, 2, 3], 'short'))} timeRange={timeRange}>
          <i />
        </ChartHover>
      </Profiler>
    );
    return { el: box(screen.getByTestId('dmap-chart-hover')), commits };
  };

  it('a new sample is exactly one commit; a move inside the sample is none', () => {
    const { el, commits } = profiled();
    move(el, 10);
    flushFrame();
    const opened = commits.length;
    expect(commits.slice(1)).toEqual(['update']);
    move(el, 12);
    flushFrame();
    expect(commits.length).toBe(opened);
    move(el, 60);
    flushFrame();
    expect(commits.length).toBe(opened + 1);
    move(el, 95);
    flushFrame();
    expect(commits.length).toBe(opened + 2);
  });

  it('gives the crosshair its own compositing layer: a move repaints nothing under the card', () => {
    const { el } = profiled();
    move(el, 50);
    flushFrame();
    expect(getComputedStyle(screen.getByTestId('dmap-chart-crosshair')).willChange).toBe('transform');
  });

  it('places the box with a style write, below and right of the sample, and sets no transition', () => {
    const { el } = profiled();
    move(el, 50);
    flushFrame();
    const tip = screen.getByTestId('dmap-chart-tooltip');
    expect(tip.style.transform).toBe('translate(60px, 20px)');
    expect(tip.style.transition).toBe('');
    expect(tip.getAttribute('aria-live')).toBeNull();
    fireEvent.keyDown(el, { key: 'ArrowRight' });
    expect(screen.getByTestId('dmap-chart-tooltip').getAttribute('aria-live')).toBe('polite');
  });
});

describe('ChartHover refresh, place and Escape', () => {
  const box = (el: HTMLElement, left = 0) => {
    el.getBoundingClientRect = () =>
      ({ left, width: 100, top: 0, height: 20, right: left + 100, bottom: 20 }) as DOMRect;
    return el;
  };
  const moveTo = (el: HTMLElement, x: number) =>
    fireEvent.pointerMove(el, { clientX: x, clientY: 5, pointerType: 'mouse' });

  it('uses the data and range of the latest render after a refresh', () => {
    const view = render(
      <ChartHover enabled series={series(history([1, 2, 3], 'short'))} timeRange={timeRange}>
        <i />
      </ChartHover>
    );
    const el = box(screen.getByTestId('dmap-chart-hover'));
    // refresh: other samples (0, 80, 100), then a move
    const fresh = { ...history([7, 8, 9], 'short'), timestamps: [0, 80, 100] } as HistoryModel;
    view.rerender(
      <ChartHover enabled series={series(fresh)} timeRange={timeRange}>
        <i />
      </ChartHover>
    );
    moveTo(el, 80);
    expect(screen.getByTestId('series').textContent).toBe('up=8');
    expect(screen.getByTestId('dmap-chart-crosshair').style.left).toBe('80%');
    expect(screen.getByTestId('dmap-chart-tooltip').style.transform).toBe('translate(90px, 20px)');
  });

  it('moves the anchor when the chart moves and the same sample is picked', () => {
    render(
      <ChartHover enabled series={series(history([1, 2, 3], 'short'))} timeRange={timeRange}>
        <i />
      </ChartHover>
    );
    const el = box(screen.getByTestId('dmap-chart-hover'));
    moveTo(el, 50);
    flushFrame();
    const tip = screen.getByTestId('dmap-chart-tooltip');
    expect(tip.style.transform).toBe('translate(60px, 20px)');
    box(el, 200); // the chart scrolled: sample 50 is now at x = 250
    moveTo(el, 250);
    flushFrame();
    expect(tip.style.transform).toBe('translate(260px, 20px)');
  });

  it('Escape closes a pointer tooltip', () => {
    render(
      <ChartHover enabled series={series(history([1, 2, 3], 'short'))} timeRange={timeRange}>
        <i />
      </ChartHover>
    );
    const el = box(screen.getByTestId('dmap-chart-hover'));
    moveTo(el, 50);
    expect(screen.getByTestId('dmap-chart-tooltip')).toBeTruthy();
    fireEvent.keyDown(el, { key: 'Escape' });
    expect(screen.queryByTestId('dmap-chart-tooltip')).toBeNull();
  });
});

describe('formatSample', () => {
  it('uses the field unit and decimals', () => {
    const h = history([1], 'percent', 1);
    if (h.state !== 'ready') {
      throw new Error('ready');
    }
    expect(formatSample(h.field, 12.345)).toBe('12.3%');
    expect(formatSample(h.field, null)).toBe('–');
    expect(formatSample(h.field, 5, undefined, undefined, (v) => `<${v}>`)).toBe('<5>');
  });
});
