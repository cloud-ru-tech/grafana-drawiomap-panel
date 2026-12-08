import { useCallback, useMemo, useState, useSyncExternalStore, type RefObject } from 'react';
import { locationService } from '@grafana/runtime';
import type { ViewBox } from '../render/zoom';
import type { ZoomOptions } from '../types';
import { canFitGridHeight, freeRows, useDashboardEditing } from './gridHeight';
import { usePanZoom } from './usePanZoom';
import type { Stage } from './useStage';
import { useStageLayout } from './useStageLayout';

/** True while the dashboard shows one panel full size (View panel): the panel has the size of the screen. */
function useViewPanel(): boolean {
  const subscribe = useCallback((notify: () => void) => {
    const sub = locationService?.getLocationObservable().subscribe(notify);
    return () => sub?.unsubscribe();
  }, []);
  return useSyncExternalStore(subscribe, () => !!locationService?.getSearchObject().viewPanel);
}

interface PanelViewInput {
  stage: Stage;
  /** The **Zoom** options of the panel, with their defaults. */
  zoom: ZoomOptions;
  /** The hash of the shown diagram: a new diagram starts at the configured view. */
  diagramHash: string | undefined;
  /** The box of the stage in the panel. */
  width: number;
  height: number;
  wrapperRef: RefObject<HTMLDivElement>;
  /** The stage element: it scrolls a diagram larger than its box. */
  containerRef: RefObject<HTMLDivElement>;
  /** The panel is open in the panel editor. */
  editing: boolean;
  panelId: number;
  /** A pointer on these targets (a card, a control of the panel) is not a gesture. */
  ignore: (t: EventTarget | null) => boolean;
  /** One finger on these targets scrubs a chart: it does not pan. */
  scrub: (t: EventTarget | null) => boolean;
}

/**
 * The view of the panel: the live view of a pan or a zoom over the configured view, the layout of the stage in its
 * box, the gestures, and the free grid rows below the diagram (dashboard edit).
 *
 * The live view is a part of the diagram (a view box). A new diagram or a new zoom option resets it to the configured
 * view. A new panel size does not: the same part shows in the new box. A refresh that shows or hides a scrollbar of
 * the page changes the width of the panel by some px, and it must not reset the zoom.
 */
export function usePanelView(input: PanelViewInput) {
  const { stage, diagramHash, width, height, wrapperRef, containerRef, editing, panelId } = input;
  const { mode, percent } = input.zoom;
  const align = input.zoom.align ?? 'top';
  const minScale = input.zoom.minScale ?? 0;
  const [view, setView] = useState<ViewBox | null>(null);

  // Reset the live view when the diagram changes (state adjustment during render).
  const [viewHash, setViewHash] = useState(diagramHash);
  if (viewHash !== diagramHash) {
    setViewHash(diagramHash);
    setView(null);
  }
  // A new zoom option resets the live view to the configured view.
  const zoomOptionKey = `${mode}|${percent}|${align}|${minScale}`;
  const [lastZoomKey, setLastZoomKey] = useState(zoomOptionKey);
  if (lastZoomKey !== zoomOptionKey) {
    setLastZoomKey(zoomOptionKey);
    setView(null);
  }

  // The options that lay the stage out. `wheel` and `pan` are options of the gestures: they are off here, so a
  // change of them lays nothing out again.
  const zoomLayout = useMemo(
    (): ZoomOptions => ({ mode, percent, wheel: false, pan: false, align, minScale }),
    [mode, percent, align, minScale]
  );
  const { live } = useStageLayout(stage, zoomLayout, { width, height }, view, containerRef);
  // Dashboard edit: the free grid rows below the diagram. Not in panel edit or View panel: the panel then has the
  // size of the editor or of the screen, not of its grid item.
  const dashboardEditing = useDashboardEditing();
  const viewPanel = useViewPanel();
  const inGrid = dashboardEditing && !editing && !viewPanel;
  const fitRows = inGrid ? freeRows(zoomLayout, stage.base, { width, height }) : 0;
  const canFit = useMemo(() => fitRows > 0 && canFitGridHeight(panelId), [fitRows, panelId]);

  const panZoom = usePanZoom({
    wrapperRef,
    stageRef: containerRef,
    root: stage.root,
    base: stage.base,
    view,
    setView,
    live,
    wheel: input.zoom.wheel,
    dragPan: input.zoom.pan,
    align,
    ignore: input.ignore,
    scrub: input.scrub,
  });

  // The configured view starts at the top-left corner of a stage that scrolls.
  const resetView = () => {
    setView(null);
    if (containerRef.current) {
      containerRef.current.scrollTop = 0;
      containerRef.current.scrollLeft = 0;
    }
  };

  return {
    panZoom,
    resetView,
    /**
     * At the configured view one finger scrolls the page and the page does not pinch-zoom over the panel. A zoomed
     * view takes all touches: one finger pans it.
     */
    touchAction: panZoom.zoomed ? 'none' : 'pan-x pan-y',
    /**
     * The grid rows that the "Fit height" button can take: the free rows below the diagram, in dashboard edit, of a
     * panel with a grid item that the fit can write. 0: no button.
     */
    fitRows: canFit ? fitRows : 0,
  };
}
