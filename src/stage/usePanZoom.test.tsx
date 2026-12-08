import React, { useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { buildCellIndex } from '../render/svgStage';
import { MAX_SCALE, MIN_SCALE, readViewBox, type ViewBox, ZOOM_STEP } from '../render/zoom';
import { DEFAULT_OPTIONS, type ZoomOptions } from '../types';
import type { Stage } from './useStage';
import { usePanZoom } from './usePanZoom';
import { useStageLayout } from './useStageLayout';

const FIT: ZoomOptions = { ...DEFAULT_OPTIONS.zoom, mode: 'fit', percent: 100, align: 'top', minScale: 0 };

function mounted(): Stage {
  const container = document.createElement('div');
  container.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><g data-cell-id="n1"/></svg>';
  const root = container.querySelector('svg') as SVGSVGElement;
  return { index: buildCellIndex(root), root, base: readViewBox(root), pending: false };
}

/** The stage layout and the gesture hook wired as the panel wires them; `reset` is the reset button. */
function Harness({ stage, height }: { stage: Stage; height: number }) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ViewBox | null>(null);
  const { live } = useStageLayout(stage, FIT, { width: 400, height }, view, wrapperRef);
  const { zoomed, zoomIn, zoomOut, canZoomIn, canZoomOut } = usePanZoom({
    wrapperRef,
    stageRef,
    root: stage.root,
    base: stage.base,
    view,
    setView,
    live,
    wheel: true,
    dragPan: true,
    align: 'top',
    ignore: () => false,
  });
  return (
    <div ref={wrapperRef} data-testid="wrapper" data-view={view ? `${view.x} ${view.y} ${view.w} ${view.h}` : ''}>
      <div ref={stageRef} data-testid="stage" />
      <button onClick={zoomIn} disabled={!canZoomIn}>
        Zoom in
      </button>
      <button onClick={zoomOut} disabled={!canZoomOut}>
        Zoom out
      </button>
      {zoomed && <button onClick={() => setView(null)}>Reset zoom</button>}
    </div>
  );
}

// three Ctrl+wheel steps of 10: the width of the base view times exp(-0.3)
const THREE_STEPS = 400 * Math.exp(-0.3);

describe('usePanZoom with the stage layout', () => {
  it('a commit batched with later wheel events carries the newest view, not the one that flipped zoomed', () => {
    const stage = mounted();
    render(<Harness stage={stage} height={200} />);
    const wrapper = screen.getByTestId('wrapper');
    // one batch: the first event flips `zoomed` and commits, the two others only write the live view
    act(() => {
      for (let i = 0; i < 3; i++) {
        wrapper.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, ctrlKey: true, bubbles: true, cancelable: true }));
      }
    });
    expect(readViewBox(stage.root!).w).toBeCloseTo(THREE_STEPS);
    // the committed state is the newest view too
    expect(wrapper.getAttribute('data-view')).toBe(stage.root!.getAttribute('viewBox'));
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeTruthy();
  });

  it('a layout pass during a gesture (a band reflow changes the stage height) keeps the live view', () => {
    const stage = mounted();
    const r = render(<Harness stage={stage} height={200} />);
    const wrapper = screen.getByTestId('wrapper');
    // each event flushed on its own: the first one commits, the view of the others is live only
    for (let i = 0; i < 3; i++) {
      fireEvent.wheel(wrapper, { deltaY: -10, ctrlKey: true });
    }
    const live = stage.root!.getAttribute('viewBox');
    expect(readViewBox(stage.root!).w).toBeCloseTo(THREE_STEPS);
    r.rerender(<Harness stage={stage} height={160} />);
    expect(stage.root!.getAttribute('viewBox')).toBe(live);
  });

  it('a reset during a gesture is authoritative: a later layout pass does not bring the live view back', () => {
    const stage = mounted();
    const r = render(<Harness stage={stage} height={200} />);
    const wrapper = screen.getByTestId('wrapper');
    for (let i = 0; i < 3; i++) {
      fireEvent.wheel(wrapper, { deltaY: -10, ctrlKey: true });
    }
    expect(readViewBox(stage.root!).w).toBeCloseTo(THREE_STEPS);
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    expect(stage.root!.getAttribute('viewBox')).toBe('0 0 400 200');
    r.rerender(<Harness stage={stage} height={160} />);
    expect(stage.root!.getAttribute('viewBox')).toBe('0 0 400 200');
    expect(screen.queryByRole('button', { name: 'Reset zoom' })).toBeNull();
  });

  it('plain wheel scales by total deltaY rather than event count, and ignores zero deltaY (#28)', () => {
    const s1 = mounted();
    const r1 = render(<Harness stage={s1} height={200} />);
    const w1 = screen.getByTestId('wrapper');
    const zero = new WheelEvent('wheel', { deltaY: 0, deltaX: 40, bubbles: true, cancelable: true });
    w1.dispatchEvent(zero);
    expect(zero.defaultPrevented).toBe(false);
    expect(readViewBox(s1.root!).w).toBe(400);
    fireEvent.wheel(w1, { deltaY: -24 });
    const oneEventWidth = readViewBox(s1.root!).w;
    r1.unmount();

    const s2 = mounted();
    render(<Harness stage={s2} height={200} />);
    const w2 = screen.getByTestId('wrapper');
    act(() => {
      for (let i = 0; i < 24; i++) {
        w2.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true, cancelable: true }));
      }
    });
    expect(readViewBox(s2.root!).w).toBeCloseTo(oneEventWidth, 6);
    expect(400 / readViewBox(s2.root!).w).toBeCloseTo(Math.exp(0.024), 6);
  });

  it('zoomIn and zoomOut step by ZOOM_STEP, return to default on inverse step, and clamp at scale bounds', () => {
    const stage = mounted();
    render(<Harness stage={stage} height={200} />);
    const zoomInBtn = screen.getByRole('button', { name: 'Zoom in' }) as HTMLButtonElement;
    const zoomOutBtn = screen.getByRole('button', { name: 'Zoom out' }) as HTMLButtonElement;
    expect(zoomInBtn.disabled).toBe(false);
    expect(zoomOutBtn.disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Reset zoom' })).toBeNull();

    fireEvent.click(zoomInBtn);
    expect(readViewBox(stage.root!).w).toBeCloseTo(400 / ZOOM_STEP, 6);
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeTruthy();

    fireEvent.click(zoomOutBtn);
    expect(readViewBox(stage.root!).w).toBeCloseTo(400, 6);
    expect(screen.queryByRole('button', { name: 'Reset zoom' })).toBeNull();

    // Hit MAX_SCALE: Zoom in disables, Zoom out stays enabled
    for (let i = 0; i < 60; i++) {
      fireEvent.click(zoomInBtn);
    }
    expect(400 / readViewBox(stage.root!).w).toBeCloseTo(MAX_SCALE, 5);
    expect(zoomInBtn.disabled).toBe(true);
    expect(zoomOutBtn.disabled).toBe(false);

    // Reset and hit MIN_SCALE: Zoom out disables, Zoom in stays enabled
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    for (let i = 0; i < 40; i++) {
      fireEvent.click(zoomOutBtn);
    }
    expect(400 / readViewBox(stage.root!).w).toBeCloseTo(MIN_SCALE, 5);
    expect(zoomOutBtn.disabled).toBe(true);
    expect(zoomInBtn.disabled).toBe(false);
  });

  it('anchors button zoom on the visible centre of an overflowing scrolled stage and reverses cleanly', () => {
    const stage = mounted();
    render(<Harness stage={stage} height={200} />);
    const stageEl = screen.getByTestId('stage');
    // Simulate a 200x100 viewport scrolled right and down into a 400x200 SVG:
    // visible centre is at client (100, 50), which maps to viewBox (300, 150) — off the (200, 100) SVG centre.
    Object.defineProperty(stageEl, 'clientWidth', { configurable: true, value: 200 });
    Object.defineProperty(stageEl, 'scrollWidth', { configurable: true, value: 400 });
    Object.defineProperty(stageEl, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(stageEl, 'scrollHeight', { configurable: true, value: 200 });
    stageEl.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 200, height: 100 });
    stage.root!.getBoundingClientRect = () => DOMRect.fromRect({ x: -200, y: -100, width: 400, height: 200 });

    const zoomInBtn = screen.getByRole('button', { name: 'Zoom in' });
    const zoomOutBtn = screen.getByRole('button', { name: 'Zoom out' });

    fireEvent.click(zoomInBtn);
    const zoomed = readViewBox(stage.root!)!;
    const expectedW = 400 / ZOOM_STEP;
    const expectedH = 200 / ZOOM_STEP;
    // Anchor at (300, 150) keeps 3/4 of the shift on the left/top (not 1/2 as SVG centre would)
    expect(zoomed.w).toBeCloseTo(expectedW, 6);
    expect(zoomed.h).toBeCloseTo(expectedH, 6);
    expect(zoomed.x).toBeCloseTo(300 - expectedW * 0.75, 6);
    expect(zoomed.y).toBeCloseTo(150 - expectedH * 0.75, 6);
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeTruthy();

    fireEvent.click(zoomOutBtn);
    const restored = readViewBox(stage.root!)!;
    expect(restored.x).toBeCloseTo(0, 6);
    expect(restored.y).toBeCloseTo(0, 6);
    expect(restored.w).toBeCloseTo(400, 6);
    expect(restored.h).toBeCloseTo(200, 6);
    expect(screen.queryByRole('button', { name: 'Reset zoom' })).toBeNull();
  });
});
