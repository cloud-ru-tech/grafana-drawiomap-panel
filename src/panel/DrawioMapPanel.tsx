import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { css } from '@emotion/css';
import type { Field, PanelProps } from '@grafana/data';
import { getDataSourceSrv, locationService } from '@grafana/runtime';
import type { DataSourceRef } from '@grafana/schema';
import { useTheme2 } from '@grafana/ui';
import type { BindResult } from '../binding/bind';
import { useCards } from '../interact/useCards';
import { NEAR_ATTR } from '../interact/useCardState';
import { FOCUS_HIDDEN_ATTR, FOCUS_STAGE_CSS } from '../render/linkFocus';
import { INTERACTIVE_ATTR } from '../render/applier';
import { Options, withDefaults, type LegendCorner } from '../types';
import { CellFocusRing, FOCUSABLE_CELL } from '../stage/CellFocusRing';
import { DEFER_ABOVE, useStage } from '../stage/useStage';
import { useStagePaint } from '../stage/useStagePaint';
import { useBoundDiagram } from '../stage/useBoundDiagram';
import { useHighlight } from '../stage/useHighlight';
import { usePanelView } from '../stage/usePanelView';
import { useProblems } from '../stage/useProblems';
import { ChartLayer } from '../visuals/ChartLayer';
import { inPortalControl } from '../visuals/ChartHover';
import { FOLLOWING_ATTR, useFollowViewport } from '../util/followViewport';
import { legendCorners } from '../components/legendCorners';
import { LastDataStamp } from '../components/LastDataStamp';
import { lastSampleTime } from '../query/frames';
import { panelStaleColor } from '../binding/color';
import { linkWidthRange } from '../binding/linkWidth';
import type { Box } from '../legend/position';
import { fitGridHeight } from '../stage/gridHeight';
import { beforeFirstResult } from '../stage/drawBeforeData';
import { CornerControls, cornerRowHeight } from '../components/CornerControls';
import { Legend } from '../legend/Legend';
import { buildLegend } from '../legend/model';
import { LEGEND_STAGE_CSS } from '../legend/highlight';
import { highlightEntries } from '../legend/highlightBy';
import { currentAddress, subscribe } from '../util/popupBus';
import { LazyBindingsPopup } from './LazyBindingsPopup';

/** The address of the open edit session of this panel, or an empty string when the panel is not in panel edit. */
function usePanelEditing(id: number) {
  const subscribe = useCallback((notify: () => void) => {
    const sub = locationService?.getLocationObservable().subscribe(notify);
    return () => sub?.unsubscribe();
  }, []);
  // The snapshot holds the pathname too: the same panel id on another dashboard is another edit session.
  const snapshot = useSyncExternalStore(
    subscribe,
    () => `${locationService?.getLocation().pathname ?? ''}\n${locationService?.getSearchObject().editPanel ?? ''}`
  );
  const [pathname, editPanel] = snapshot.split('\n');
  return editPanel === String(id) ? `${pathname}\n${editPanel}` : '';
}

const styles = {
  wrapper: css`
    position: relative;
    width: 100%;
    height: 100%;
  `,
  // The stage holds the root svg and the chart regions (ChartLayer), which place themselves in it.
  // The outline of a cell group takes the box of the group, the whole viewport with a draw.io HTML label: the focus
  // ring is CellFocusRing, on the painted box.
  // Only cells that open a card show the hand cursor. Other cells keep the parent cursor.
  // The notes are here, not in the text: a comment in the text goes to every viewer.
  stage: css`
    width: 100%;
    position: relative;
    & > svg {
      display: block;
    }
    & ${FOCUSABLE_CELL} {
      outline: none;
    }
    & [data-cell-id][role='button']:not([${INTERACTIVE_ATTR}]) {
      cursor: inherit;
    }
    & [${INTERACTIVE_ATTR}],
    &[${NEAR_ATTR}] {
      cursor: pointer;
    }
    ${FOCUS_STAGE_CSS}
    ${LEGEND_STAGE_CSS}
  `,
  /*
   * The controls over the diagram: the corner row, the last data timestamp and the legend. They are in a box of their
   * own beside the stage, not around it: the offsets that follow the scroll of the page (useFollowViewport) are
   * inherited CSS variables of this box, so a scroll computes the style of these items only, never of the svg.
   * The box takes no pointer (the items do) and is above the focus ring of a cell (z-index 1, later in the panel),
   * below the cards (z-index 3). In it the timestamp and the legend (z-index 1) are below the corner row (z-index 2).
   */
  controls: css`
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
    contain: layout style;
    /* while the items follow the scroll, each one is a layer of its own: a move paints nothing again */
    &[${FOLLOWING_ATTR}] > * {
      will-change: transform;
    }
  `,
  empty: css`
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    opacity: 0.7;
  `,
};

/** The name of a datasource from the datasource service of Grafana; undefined when the service does not know it. */
function datasourceName(ref: DataSourceRef | string): string | undefined {
  try {
    return getDataSourceSrv().getInstanceSettings(ref)?.name;
  } catch {
    // no datasource service (a test host)
    return undefined;
  }
}

/**
 * The field of each status refId, from the first series that a status use selects: the legend takes the title and
 * the scale of a refId from it (`buildLegend`).
 */
function statusFields(bound: BindResult): Map<string, Field> {
  const fields = new Map<string, Field>();
  for (const cell of bound.cells.values()) {
    for (const { use, series } of cell.uses) {
      if (use.kind === 'status' && !fields.has(use.refId) && series.length) {
        fields.set(use.refId, series[0].field);
      }
    }
  }
  return fields;
}

export function DrawioMapPanel(props: PanelProps<Options>) {
  // before the first result of a panel that "Draw before data" opened: the placeholder data reads as loading
  const data = beforeFirstResult(props.onOptionsChange, props.data);
  const session = usePanelEditing(props.id);
  const editing = session !== '';
  const [popup, setPopup] = useState(false);
  // LazyBindingsPopup reads the opener in the render of this state change and gives it the focus back on close.
  const openPopup = useCallback(() => setPopup(true), []);
  // The popup lives as long as the edit session of this panel: leaving panel edit (navigation, "Back to dashboard",
  // browser back) or unmounting drops it with its draft, also while its chunk still loads.
  // A change of the address (another dashboard, another panel id) is a new session too: the draft is dropped.
  const [wasSession, setWasSession] = useState(session);
  if (wasSession !== session) {
    setWasSession(session);
    setPopup(false);
  }
  // The "Edit bindings" button of the options pane asks for the popup through the addressed bus.
  useEffect(() => {
    if (!editing) {
      return;
    }
    return subscribe(currentAddress(), openPopup);
    // The session is the address: a new one subscribes again.
  }, [session, editing, openPopup]);
  const closePopup = useCallback(() => setPopup(false), []);
  // Sandbox hosts do not provide a definite percentage-height containing block.
  return (
    <>
      <div style={{ width: props.width, height: props.height }}>
        <DrawioMapPanelView {...props} data={data} editing={editing} onEditBindings={openPopup} />
      </div>
      {editing && popup ? (
        <LazyBindingsPopup
          options={props.options}
          data={data}
          timeZone={props.timeZone}
          fieldConfig={props.fieldConfig}
          replaceVariables={props.replaceVariables}
          onOptionsChange={props.onOptionsChange}
          onClose={closePopup}
        />
      ) : null}
    </>
  );
}

interface ViewProps extends PanelProps<Options> {
  /** The panel is open in the panel editor: the corner shows the "Edit bindings" button. */
  editing: boolean;
  onEditBindings: () => void;
}

function DrawioMapPanelView(props: ViewProps) {
  const { options, data, width, height, fieldConfig, replaceVariables, timeZone, timeRange, editing } = props;
  const theme = useTheme2();
  const opts = withDefaults(options);
  // The **Stale colour** option: a Grafana colour name (it follows the theme) or a CSS colour.
  const staleColor = panelStaleColor(theme, opts.stale?.color);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const attachStage = useCallback((element: HTMLDivElement | null) => {
    containerRef.current = element;
    setViewport(element);
  }, []);
  const stage = useStage(containerRef, opts.diagram?.svg, DEFER_ABOVE);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [wrapperEl, setWrapperEl] = useState<HTMLDivElement | null>(null);
  const attachWrapper = useCallback((element: HTMLDivElement | null) => {
    wrapperRef.current = element;
    setWrapperEl(element);
  }, []);
  // the box of the controls: the corner row, the timestamp and the legend
  const [controlsEl, setControlsEl] = useState<HTMLDivElement | null>(null);

  // The bind runs on new data, a new diagram or a new config; the clock runs only the stale pass (spec 3.5).
  // While the deferred build of a large diagram runs, the stage is empty: nothing of another diagram binds or shows.
  // `bound` is the bind result at the clock: the cards, the chart regions and the problems read it. `patches` are its
  // patches for the painter and the legend; `charts` are its chart regions (spec 3.9).
  const { validated, bound, patches, charts, cardContext, linkWidth } = useBoundDiagram({
    index: stage.index,
    xml: opts.diagram?.xml,
    config: options.config,
    data,
    linkWidth: opts.linkWidth,
    theme,
    fieldThresholds: fieldConfig.defaults.thresholds,
    replaceVariables,
    timeZone,
    editing,
  });
  // View mode builds the data problems only; panel edit loads the setup problems in a chunk of their own.
  const problems = useProblems({
    bound,
    config: validated.parsed.config,
    index: stage.index,
    data,
    replaceVariables,
    editing,
    showData: opts.problems.show,
    datasourceName,
  });

  // The corner row, the legend and the timestamp stay in the part of the panel that the page shows. The offsets go
  // on the box of the controls, not on the wrapper: the wrapper holds the svg.
  useFollowViewport(wrapperEl, controlsEl);
  const stageHeight = Math.max(1, height);

  // The colour legend: the scales of the bound cells. A legend entry under the pointer highlights its cells.
  const legendOptions = opts.legend;
  const legendBlocks = useMemo(() => {
    if (!legendOptions.show) {
      return [];
    }
    return buildLegend(patches, statusFields(bound), {
      theme,
      fieldThresholds: fieldConfig.defaults.thresholds,
      staleColor,
      linkWidth,
    });
  }, [legendOptions.show, patches, bound, theme, fieldConfig.defaults.thresholds, staleColor, linkWidth]);
  const legendMembers = useMemo(() => [...new Set(legendBlocks.flatMap((b) => b.cellIds))], [legendBlocks]);
  const legendRef = useRef<HTMLElement>(null);
  // The last data timestamp shares the bottom row with the legend: it reads the box of the legend at its corner.
  const [legendBox, setLegendBox] = useState<Box | null>(null);
  // A box less than 1 px from the last one is the last one, and the view does not render: the timestamp keeps 4 px
  // from the legend and needs no finer place. While the page scrolls and cuts the legend to the visible part, the
  // legend reports its height from whole px of its content, and its place in client px: the same box can then differ
  // by a part of a px.
  const onLegendBox = useCallback(
    (b: Box | null) =>
      setLegendBox((old) =>
        old && b && (['x', 'y', 'width', 'height'] as const).every((k) => Math.abs(old[k] - b[k]) < 1) ? old : b
      ),
    []
  );
  const stampRef = useRef<HTMLElement>(null);
  // The bottom row that a top legend keeps free for the timestamp while the two follow the view (LastDataStamp
  // `onRow`); 0 with no timestamp. It follows the places with the whole panel in view: a scroll does not change it.
  const [stampRow, setStampRow] = useState(0);
  const lastTime = useMemo(
    () => (legendOptions.timestamp === false ? undefined : lastSampleTime(data.series)),
    [legendOptions.timestamp, data.series]
  );

  const corner = useRef<HTMLDivElement>(null);
  // the drawn height of the top-left row (CornerControls); 0 without layout
  const [cornerRow, setCornerRow] = useState(0);
  // The controls of the panel: a pointer on them does not pan the view and does not change the card.
  const onControl = (t: EventTarget | null) =>
    t instanceof Node &&
    (inPortalControl(t) ||
      !!corner.current?.contains(t) ||
      !!legendRef.current?.contains(t) ||
      !!stampRef.current?.contains(t));

  // The view and the cards need each other only at an event: a pointer on a card is not a gesture, and the card input
  // asks whether a gesture runs. The view comes first (its layout tells the root before the cards listen there, as
  // the cards expect), so its gestures find the card through this ref.
  const inCard = useRef<(t: EventTarget | null) => boolean>(() => false);
  const panel = usePanelView({
    stage,
    zoom: opts.zoom,
    diagramHash: opts.diagram?.hash,
    width,
    height: stageHeight,
    wrapperRef,
    containerRef,
    editing,
    panelId: props.id,
    ignore: (t) => inCard.current(t) || onControl(t),
    // the hover surface of a chart region (ChartHover): a finger on it reads the samples
    scrub: (t) => t instanceof Element && !!t.closest('[data-testid="dmap-chart-hover"]'),
  });
  const { panZoom } = panel;
  const cards = useCards({
    root: stage.root,
    index: stage.index,
    diagramHash: opts.diagram?.hash,
    diagramXml: opts.diagram?.xml,
    bound,
    patches,
    ctx: cardContext,
    hoverKinds: opts.hover.kinds,
    focusMode: opts.hover.focus,
    wrapperRef,
    wrapperEl,
    stageRef: containerRef,
    width,
    height,
    timeRange,
    timeZone,
    onControl,
    panZoom,
  });
  useLayoutEffect(() => {
    inCard.current = cards.inCard;
  }, [cards.inCard]);

  // Apply patches, redraw the overlay and the value labels once per frame.
  useStagePaint(stage, patches, {
    theme,
    linkWidth: linkWidthRange(linkWidth),
    interactive: cards.interactive,
    xml: opts.diagram?.xml,
    staleColor,
    editing,
  });
  // After the patches (the same frame order): the cells of the legend entry, of the legend row of the diagram or of
  // the problem list row under the pointer. The problem list and the legend write the store; nothing renders.
  // The **Highlight by** selection is the last source of the same marks: it stays until the control changes it.
  const highlightBy = useMemo(() => highlightEntries(options.highlightBy), [options.highlightBy]);
  const { store: highlight, groups: highlightGroups } = useHighlight(stage, {
    legendMembers,
    legendShown: legendBlocks.length > 0,
    patches,
    problems,
    entries: highlightBy,
    xml: opts.diagram?.xml,
  });

  if (!opts.diagram?.svg) {
    return (
      <div className={styles.empty} data-testid="dmap-empty">
        {editing
          ? 'No diagram. Edit the panel and open the draw.io editor or import a .drawio file.'
          : 'This panel has no diagram.'}
      </div>
    );
  }

  const showZoomControls = opts.zoom.controls !== false;
  const rowHeight = Math.max(
    cornerRowHeight(
      panZoom.zoomed || showZoomControls || editing || panel.fitRows > 0 || highlightGroups.length > 0,
      problems.length
    ),
    cornerRow
  );
  const corners = legendCorners(rowHeight, width);
  // a saved corner that this version does not know
  const legendCorner: LegendCorner = corners[legendOptions.corner] ? legendOptions.corner : 'bottom-right';
  const legend = legendOptions.show ? (
    <Legend
      ref={legendRef}
      blocks={legendBlocks}
      collapsed={legendOptions.collapsed}
      onHighlight={highlight.setLegend}
      style={corners[legendCorner]}
      corner={legendCorner}
      onCornerBox={onLegendBox}
      keepBelow={stampRow}
    />
  ) : null;

  return (
    <div
      className={styles.wrapper}
      ref={attachWrapper}
      {...{ [FOCUS_HIDDEN_ATTR]: cards.focusHidden ? '' : undefined }}
      data-testid="dmap-panel"
      data-dmap-cells={stage.index.size}
      data-dmap-patched={patches.size}
      data-dmap-problems={problems.length}
      data-dmap-hash={opts.diagram.hash}
      data-dmap-pending={stage.pending ? 'true' : undefined}
      style={{ colorScheme: theme.isDark ? 'dark' : 'light', touchAction: panel.touchAction }}
      onClick={cards.onClick}
      onKeyDown={cards.onKeyDown}
      onPointerMove={cards.onPointerMove}
    >
      {/* Chrome does not carry pan restrictions into a scroll container: the stage needs its own touch-action. */}
      <div
        ref={attachStage}
        className={styles.stage}
        style={{
          touchAction: panel.touchAction,
          height: stageHeight,
          // the focus scrim of a diagram with no page colour: the colour behind the panel (the dashboard canvas on a
          // transparent panel)
          ['--dmap-scrim' as string]: props.transparent
            ? theme.colors.background.canvas
            : theme.components.panel.background,
        }}
        data-testid="dmap-stage"
      />
      {charts.length ? (
        <ChartLayer
          root={stage.root}
          cells={stage.index}
          viewport={viewport}
          charts={charts}
          bound={bound}
          ctx={cardContext}
          timeRange={data.timeRange}
          timeZone={data.request?.timezone}
        />
      ) : null}
      {stage.error ? <div className={styles.empty}>{stage.error}</div> : null}
      <CellFocusRing stage={stage} wrapperRef={wrapperRef} container={viewport} />
      <div ref={setControlsEl} className={styles.controls} data-testid="dmap-controls">
        <CornerControls
          ref={corner}
          zoomed={panZoom.zoomed}
          zoomControls={showZoomControls}
          editing={editing}
          width={width}
          problems={problems}
          staleColor={staleColor}
          light={highlight}
          highlightGroups={highlightGroups}
          selection={highlight}
          height={height}
          onZoomIn={panZoom.zoomIn}
          onZoomOut={panZoom.zoomOut}
          canZoomIn={panZoom.canZoomIn}
          canZoomOut={panZoom.canZoomOut}
          onReset={panel.resetView}
          onRowHeight={setCornerRow}
          fitRows={panel.fitRows}
          onFitHeight={() => fitGridHeight(props.id, panel.fitRows)}
          onEditBindings={() => {
            cards.close();
            props.onEditBindings();
          }}
        />
        {lastTime === undefined ? null : (
          <LastDataStamp
            ref={stampRef}
            time={lastTime}
            timeZone={timeZone}
            corner={legendCorner}
            legend={legendOptions.show ? legendBox : null}
            area={{ width, height }}
            onRow={setStampRow}
          />
        )}
        {legend}
      </div>
      {cards.host}
    </div>
  );
}
