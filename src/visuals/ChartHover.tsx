import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { css } from '@emotion/css';
import {
  createTheme,
  dateTimeFormat,
  FieldType,
  formattedValueToString,
  type Field,
  type GrafanaTheme2,
  type TimeRange,
} from '@grafana/data';
import { SeriesTable, useStyles2, useTheme2 } from '@grafana/ui';
import { fieldDisplay, type HistoryModel } from '../query/frames';
import { alignedSamples, nearestIndex, sampleTimes, timeAt, tooltipRows } from './hoverSample';
import type { ChartLine } from './SparklineView';
import { placeTooltip, TOOLTIP_OFFSET } from './tooltipPlace';
import { SandboxPortal } from '../util/sandboxHost';

/** One series of the tooltip. */
export interface HoverSeries {
  name: string;
  color: string;
  history: HistoryModel;
  /** the formatter of the row, when the field alone does not give it */
  format?: (value: number) => string;
  /** a line with no finite value: the tooltip shows "No data" for it (spec 3.7) */
  noData?: boolean;
}

/** A prepared line as the history that the tooltip reads. */
function lineHistory(line: ChartLine): HistoryModel {
  return {
    state: 'ready',
    field: { name: line.label, type: FieldType.number, config: {}, values: line.values },
    timeField: { name: 'Time', type: FieldType.time, config: {}, values: line.times },
    timestamps: line.times,
    values: line.values,
  };
}

/** The chart of a row as the tooltip reads it: the directions of an updown chart, or the lines of a history chart. */
interface HoverSource {
  directions?: ReadonlyArray<{ label: string; color: string; history: HistoryModel }>;
  lines?: readonly ChartLine[];
  /** the formatter of the history row: its lines have no field of their own */
  format?: (value: number) => string;
}

/**
 * The tooltip series of a chart: one for each direction of an updown chart, else one for each drawn line of a history
 * chart. The card rows and the chart regions build their series here, so the two tooltips of one row read the same.
 */
export function hoverSeriesOf({ directions, lines, format }: HoverSource): HoverSeries[] {
  if (directions) {
    return directions.map((d) => ({ name: d.label, color: d.color, history: d.history }));
  }
  return (lines ?? []).map((l) => ({
    name: l.label,
    color: l.color,
    history: lineHistory(l),
    format,
    noData: l.noData,
  }));
}

export interface ChartHoverProps {
  /** The tooltip shows only when true (the pinned card). Otherwise the children render as they are. */
  enabled: boolean;
  series: HoverSeries[];
  timeRange: TimeRange;
  timeZone?: string;
  /** Width of the chart in px when it is narrower than the row: the pointer maps over the chart, not the row. */
  width?: number;
  label?: string;
  /** the series after the drawn lines: the tooltip ends with "+N more" (spec 3.7) */
  more?: number;
  /**
   * The chart is in a row with a link: a click or a tap opens the link. The tooltip shows on a mouse or pen hover
   * only: a press, a pressed drag and a touch do not scrub, and the chart is not a stop of the Tab order (the row link is).
   */
  linked?: boolean;
  children: React.ReactNode;
}

const getStyles = (theme: GrafanaTheme2) => ({
  // pan-y: a horizontal drag on a phone scrubs the chart, a vertical drag still scrolls the sheet
  wrap: css`
    position: relative;
    touch-action: pan-y;
    &:focus-visible {
      outline: 2px solid ${theme.colors.primary.border};
      outline-offset: 1px;
    }
  `,
  // Own compositing layer. WebKit paints the card in the layer of the diagram: a move of the line would repaint
  // the diagram under the card (slow on a dense diagram). With its own layer the move repaints nothing.
  line: css`
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    pointer-events: none;
    will-change: transform;
    background: ${theme.colors.text.secondary};
    opacity: 0.7;
  `,
  // The look of the Grafana tooltip container (background, shadow, padding, radius, z-index). Its own
  // compositing layer and no transition: a new sample repaints this box only, at once.
  box: css`
    position: fixed;
    left: 0;
    top: 0;
    pointer-events: none;
    will-change: transform;
    overflow: hidden;
    max-width: 800px;
    padding: ${theme.spacing(1)};
    background: ${theme.colors.background.elevated};
    box-shadow: ${theme.shadows.z2};
    border-radius: ${theme.shape.radius.default};
    z-index: ${theme.zIndex.tooltip};
  `,
  more: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
});

/** Frames the box without a ResizeObserver waits for a size before it gives up. */
const PLACE_RETRIES = 10;

/**
 * The mark of a control of the panel that lives in a portal outside the panel (the pinned problem list): a pointer or a
 * key in it does not close the card, does not pin a cell and does not pan the view.
 */
export const PORTAL_CONTROL_ATTR = 'data-dmap-control';
export const inPortalControl = (t: EventTarget | null) =>
  t instanceof Element
    ? !!t.closest(`[${PORTAL_CONTROL_ATTR}]`)
    : t instanceof Node && !!t.parentElement?.closest(`[${PORTAL_CONTROL_ATTR}]`);

/**
 * The positioned box of the tooltip. The Grafana VizTooltipContainer places itself with a state write in a layout
 * effect and a ResizeObserver (two to four commits for each sample) and moves with a 100 ms transition, so the
 * box trails the pointer. This box writes its place to the DOM, no state, no transition: one commit for each
 * sample. Only a keyboard step is a live region: a pointer scrub would flood a screen reader.
 *
 * The sandbox host (`SandboxPortal`) goes into the document in a layout effect of a parent, after the layout effect of
 * this box: the first measurement sees no size. The box stays hidden until it has a size. A ResizeObserver reports the
 * size when the box is in the document and on each change of its content; without one, frames retry. A change
 * of the viewport places the box again.
 */
export function TooltipBox({
  x,
  y,
  anchorHeight = 0,
  live,
  className,
  id,
  testId = 'dmap-chart-tooltip',
  control = false,
  children,
}: {
  x: number;
  y: number;
  /** the height of the anchor box below (x, y): the box goes below it or above it, never over it */
  anchorHeight?: number;
  live: boolean;
  className: string;
  /** the id that the `aria-describedby` of the anchor points to */
  id?: string;
  testId?: string;
  /** The box is a control of the panel in a portal (`PORTAL_CONTROL_ATTR`): the card and the stage leave it alone. */
  control?: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // the anchor of the latest commit, for a size report or a viewport change later
  const anchor = useRef({ x, y, height: anchorHeight });
  // Places the box from its current size. True when the box is in the document and has a size.
  const place = useCallback(() => {
    const el = ref.current;
    if (!el || !el.isConnected) {
      return false;
    }
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    // the view without the scrollbars; jsdom has no client size
    const root = document.documentElement;
    const p = placeTooltip(
      anchor.current.x,
      anchor.current.y,
      w,
      h,
      root.clientWidth || window.innerWidth,
      root.clientHeight || window.innerHeight,
      TOOLTIP_OFFSET,
      TOOLTIP_OFFSET,
      anchor.current.height
    );
    el.style.transform = `translate(${p.x}px, ${p.y}px)`;
    if (w > 0 && h > 0) {
      el.style.visibility = '';
      return true;
    }
    return false;
  }, []);
  const observed = typeof ResizeObserver === 'function';
  // Each commit: a new anchor or new content. Without a ResizeObserver, frames retry until the box has a size.
  useLayoutEffect(() => {
    anchor.current = { x, y, height: anchorHeight };
    if (place() || observed) {
      return;
    }
    let tries = 0;
    let frame: number | undefined;
    const retry = () => {
      frame = undefined;
      if (!place() && ++tries < PLACE_RETRIES) {
        frame = requestAnimationFrame(retry);
      }
    };
    frame = requestAnimationFrame(retry);
    return () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    };
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) {
      return;
    }
    const again = () => void place();
    const observer = observed ? new ResizeObserver(again) : undefined;
    observer?.observe(el);
    const viewport = window.visualViewport;
    window.addEventListener('resize', again);
    viewport?.addEventListener('resize', again);
    viewport?.addEventListener('scroll', again);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', again);
      viewport?.removeEventListener('resize', again);
      viewport?.removeEventListener('scroll', again);
    };
  }, [place, observed]);
  return (
    <div
      ref={ref}
      className={className}
      style={{ visibility: 'hidden' }}
      id={id}
      role={id ? 'tooltip' : undefined}
      data-testid={testId}
      {...(control ? { [PORTAL_CONTROL_ATTR]: '' } : {})}
      aria-live={live ? 'polite' : undefined}
      aria-atomic="true"
    >
      {children}
    </div>
  );
}

/** The formatted value of a sample: the row formatter or the field display processor, "–" for a gap. */
export function formatSample(
  field: Field,
  value: number | null,
  theme: GrafanaTheme2 = createTheme(),
  timeZone?: string,
  format?: (value: number) => string
): string {
  if (value === null) {
    return '–';
  }
  return format ? format(value) : formattedValueToString(fieldDisplay(field, theme, timeZone)(value));
}

interface Hover {
  /** time of the hovered sample in ms: the state changes only when this changes */
  time: number;
  /** the crosshair and the tooltip sit on the sample, not on the pointer (as the Grafana tooltip does) */
  fraction: number;
  x: number;
  y: number;
  kind: 'mouse' | 'touch' | 'key';
}

/**
 * Crosshair and the standard Grafana tooltip (time header, colour, name and value of each series) over a
 * card chart. It reads the prepared history only and never changes the chart or its Y range. It adds no
 * click handler, so a click on the chart of a row with a link opens the link (`linked`). Off when the card is not
 * pinned.
 * Keyboard: the chart is focusable, Left and Right move the sample, Escape hides the tooltip. A `linked` chart is
 * not focusable: the row link around it takes the focus and Enter.
 */
export function ChartHover({
  enabled,
  series,
  timeRange,
  timeZone,
  width,
  label,
  more,
  linked = false,
  children,
}: ChartHoverProps) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Hover>();

  const from = timeRange.from.valueOf();
  const to = timeRange.to.valueOf();
  const ready = useMemo(
    () =>
      series.flatMap((s) =>
        s.history.state === 'ready' ? [{ s, timestamps: s.history.timestamps, values: s.history.values }] : []
      ),
    [series]
  );
  // the pointer handler reads the data, range and hover of the latest commit; a handler that writes the hover also
  // writes it here at once, so the next event compares with it before React renders
  const latest = useRef({ ready, from, to, hover });
  useLayoutEffect(() => {
    latest.current = { ready, from, to, hover };
  });
  // After a render for a move, later moves of the same frame (a mouse of high rate in Safari) only note their place;
  // the frame then shows the last one.
  const frame = useRef<number>();
  const pending = useRef<{ clientX: number; kind: 'mouse' | 'touch' }>();
  const cancelFrame = useCallback(() => {
    if (frame.current !== undefined) {
      cancelAnimationFrame(frame.current);
      frame.current = undefined;
    }
    pending.current = undefined;
  }, []);
  useEffect(() => cancelFrame, [cancelFrame]);
  /** Writes the hover at once (a flushed render), and notes it for the next event. */
  const show = useCallback((next: Hover | undefined) => {
    latest.current.hover = next;
    flushSync(() => setHover(next));
  }, []);
  const kind = hover?.kind;
  useEffect(() => {
    if (kind !== 'touch') {
      return;
    }
    // a touch tooltip stays after the finger lifts; the next touch outside the chart removes it
    const away = (ev: PointerEvent) => {
      if (!ref.current?.contains(ev.target as Node)) {
        cancelFrame();
        show(undefined);
      }
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [kind, cancelFrame, show]);
  const rows = useMemo(() => {
    if (!enabled || !hover) {
      return undefined;
    }
    return tooltipRows(
      ready.map(({ s, timestamps, values }) => {
        const field = (s.history as Extract<HistoryModel, { state: 'ready' }>).field;
        return {
          label: s.name,
          color: s.color,
          times: timestamps,
          values,
          noData: s.noData,
          format: (value: number) => formatSample(field, value, theme, timeZone, s.format),
        };
      }),
      hover.time,
      more
    );
  }, [enabled, hover, ready, theme, timeZone, more]);

  if (!enabled) {
    return <>{children}</>;
  }
  // A pointer event turns into a sample at once, and the new sample renders in the same event (flushSync). A wait
  // for a frame first, and a render that React schedules for a later task, put the crosshair and the values one or
  // more frames behind the pointer (Safari). The state changes only when the sample changes. After a render for a
  // move, later moves render only at the next frame callback (see `frame`): about one render per frame, at most two.
  // True when the hover changed.
  const place = (clientX: number, kind: 'mouse' | 'touch'): boolean => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || r.width <= 0) {
      return false;
    }
    const { ready: rd, from: f, to: t, hover: cur } = latest.current;
    const picked = alignedSamples(rd, timeAt((clientX - r.left) / r.width, f, t));
    if (!picked) {
      return false;
    }
    const fraction = t > f ? Math.min(1, Math.max(0, (picked.time - f) / (t - f))) : 0;
    const next: Hover = {
      time: picked.time,
      fraction,
      x: Math.round(r.left + fraction * r.width),
      y: Math.round(r.top + r.height / 2),
      kind,
    };
    // The same sample at the same place: no state write at all. A write of an equal value would still run the
    // component once before React drops the result.
    if (cur && cur.time === next.time && cur.kind === kind && cur.x === next.x && cur.y === next.y) {
      return false;
    }
    show(next);
    return true;
  };
  const move = (ev: React.PointerEvent) => {
    // in a linked row a press, a pressed drag or a finger is for the link: no sample
    if (linked && (ev.pointerType === 'touch' || ev.type === 'pointerdown' || ev.buttons !== 0)) {
      return;
    }
    const at = { clientX: ev.clientX, kind: ev.pointerType === 'touch' ? ('touch' as const) : ('mouse' as const) };
    if (frame.current !== undefined) {
      // this frame rendered a move already: show the last place at the frame
      pending.current = at;
      return;
    }
    if (place(at.clientX, at.kind)) {
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined;
        const p = pending.current;
        pending.current = undefined;
        if (p) {
          place(p.clientX, p.kind);
        }
      });
    }
  };
  const clear = () => {
    cancelFrame();
    show(undefined);
  };
  const key = (ev: React.KeyboardEvent) => {
    if (ev.key === 'Escape') {
      // a noted move must not open the tooltip again after Escape; the event goes on to close the card when nothing
      // was open
      cancelFrame();
      if (hover) {
        ev.stopPropagation();
        ev.preventDefault();
        show(undefined);
      }
      return;
    }
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') {
      return;
    }
    const times = sampleTimes(ready);
    const r = ref.current?.getBoundingClientRect();
    if (!times.length || !r) {
      return;
    }
    ev.preventDefault();
    cancelFrame();
    const step = ev.key === 'ArrowRight' ? 1 : -1;
    const at = hover ? nearestIndex(times, hover.time) + step : times.length - 1;
    const t = times[Math.min(times.length - 1, Math.max(0, at))];
    const fraction = to > from ? Math.min(1, Math.max(0, (t - from) / (to - from))) : 0;
    setHover({ time: t, fraction, x: r.left + fraction * r.width, y: r.top + r.height / 2, kind: 'key' });
  };
  return (
    <div
      ref={ref}
      className={styles.wrap}
      style={width === undefined ? undefined : { width }}
      data-testid="dmap-chart-hover"
      data-tooltip-open={rows ? 'true' : undefined}
      tabIndex={linked ? undefined : 0}
      role={linked ? undefined : 'group'}
      aria-label={
        linked ? undefined : `${label ?? series[0]?.name ?? 'Chart'}: use the left and right arrow keys to read values`
      }
      onPointerDown={move}
      onPointerMove={move}
      onPointerLeave={(ev) => {
        if (ev.pointerType !== 'touch') {
          cancelFrame();
          if (latest.current.hover?.kind !== 'key') {
            show(undefined);
          }
        }
      }}
      onPointerCancel={clear}
      onBlur={() => {
        if (latest.current.hover?.kind === 'key') {
          show(undefined);
        }
      }}
      onKeyDown={key}
    >
      {children}
      {rows && hover ? (
        <>
          <div
            className={styles.line}
            data-testid="dmap-chart-crosshair"
            style={{ left: `${Math.min(1, Math.max(0, hover.fraction)) * 100}%` }}
          />
          <SandboxPortal>
            <TooltipBox x={hover.x} y={hover.y} live={hover.kind === 'key'} className={styles.box}>
              <SeriesTable
                timestamp={dateTimeFormat(rows.time, { timeZone, format: 'YYYY-MM-DD HH:mm:ss' })}
                series={rows.list}
              />
              {rows.more ? (
                <div className={styles.more} data-testid="dmap-chart-more">
                  +{rows.more} more
                </div>
              ) : null}
            </TooltipBox>
          </SandboxPortal>
        </>
      ) : null}
    </div>
  );
}
