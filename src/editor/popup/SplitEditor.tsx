import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import type { DataFrame, FieldConfigSource, PanelData, PanelProps } from '@grafana/data';
import { Alert, Button, CodeEditor, ConfirmModal, useTheme2, type Monaco, type MonacoEditor } from '@grafana/ui';
import { isMap, isNode, isScalar, type Document } from 'yaml';
import type { BindResultV4 } from '../../binding/bindV4';
import { bindContextFor } from '../../binding/context';
import { endContextOf, type EndContext } from '../../binding/edgeEnds';
import { snapshotV4 } from '../../binding/rowData';
import { useYamlMarkers, type EditorInstance } from '../../options/useYamlMarkers';
import { check, rangeOf, toYaml } from '../../options/ConfigYamlEditor';
import { readYaml } from '../../options/yamlConfig';
import { isEmptyConfig } from '../../model/starter';
import { StarterNotice, starterText } from '../../options/StarterNotice';
import { configUpdate } from '../../options/storedConfig';
import { refIdsOf } from '../../query/panelTargets';
import { indexSeries } from '../../query/seriesIndex';
import { fitCells, type ViewBox } from '../../render/zoom';
import { useBoundDiagram } from '../../stage/useBoundDiagram';
import { useStage } from '../../stage/useStage';
import { withDefaults, type Diagram, type Options, type PatchMap, type LinkWidthOptions } from '../../types';
import { chartUsesV4 } from '../../visuals/ChartLayer';
import { setCellAttrs } from '../setCellAttrs';
import { history, pushVersion, redo, undo } from '../history';
import { baseRevision, hasConflict } from '../revision';
import { cellsForPath, type CellSet } from '../split/cellsForPath';
import { classNamesOf, registerCompletion, registerHover, type CompletionSource } from '../split/completion';
import { reportCounts } from '../split/reportCounts';
import { pathAt, readDraft } from '../split/yamlPath';
import { parsePath } from '../../model/yamlPath';
import { DiagramStage, type StageSelection } from './DiagramStage';
import { InspectorV4, type CellWrite } from './InspectorV4';
import { classOfPath, MatchReport, type ReportFollow, type ReportPick } from './MatchReport';
import { PluginDialog } from './PluginDialog';
import { PopupLayout } from './PopupLayout';
import { useOverlay } from './overlayStack';
import { usePopupKeys } from './usePopupKeys';
import { panelStaleColor } from '../../binding/color';
import { linkWidthRange } from '../../binding/linkWidth';

export interface SplitEditorProps {
  /** The saved options of the panel. The code box starts with `options.config`; later changes do not reset it. */
  options: Options;
  /** The data of the panel: the popup runs no query (spec 5.1). */
  data: PanelData;
  timeZone: string;
  fieldConfig: FieldConfigSource;
  replaceVariables: PanelProps['replaceVariables'];
  onOptionsChange?: PanelProps<Options>['onOptionsChange'];
  /** When set, show the editor in a dialog and confirm before dropping a dirty draft. */
  onClose?: () => void;
}

/** The editor waits this long after the last cursor move (spec 5.3). */
export const CURSOR_WAIT_MS = 150;
/**
 * The editor waits this long after the last keystroke, then reads the text: the draft, the markers, the report and the
 * bind. A blur, Apply, Ctrl+S and a close read the text at once. The draft reaches the host only through Apply, which
 * reads the text first, so the wait never hides a keystroke from a save. (`ConfigYamlEditor` does not wait: Grafana
 * reads its value at the start of a save, with no blur before.)
 */
export const SETTLE_MS = 150;
/** The margin around the highlighted cells when the stage zooms to them, as a share of the larger side of the diagram. */
const FIT_MARGIN = 0.03;
const MARKER_OWNER = 'drawiomap-split-editor';
const NO_CELLS: CellSet = { cells: [], lighter: [], badges: new Map() };

/** The start of the key at a path of plain keys, or undefined when the text has no such key. */
function keyStart(doc: Document, parts: string[]): number | undefined {
  let node: unknown = doc.contents;
  let start: number | undefined;
  for (const part of parts) {
    const pair = isMap(node) ? node.items.find((p) => isScalar(p.key) && String(p.key.value) === part) : undefined;
    if (!pair || !isNode(pair.key) || !pair.key.range) {
      return undefined;
    }
    start = pair.key.range[0];
    node = pair.value;
  }
  return start;
}

/** The report tab of a YAML path: the tab of its class, the tab without a class for `overrides…`, else none. */
function followOf(path: string | null): ReportFollow | undefined {
  const cls = classOfPath(path ?? undefined);
  if (cls !== undefined) {
    return { group: cls };
  }
  return path && parsePath(path)[0] === 'overrides' ? { group: null } : undefined;
}

/**
 * The YAML place of a clicked cell (spec 5.4): `overrides.<id>` when it exists, else `classes.<bind>`, else the end of
 * the last line of `classes`.
 */
function cellPlace(text: string, id: string, bind: string | undefined): number | undefined {
  const doc = readDraft(text).doc;
  const place = keyStart(doc, ['overrides', id]) ?? (bind === undefined ? undefined : keyStart(doc, ['classes', bind]));
  if (place !== undefined) {
    return place;
  }
  // A cell with no bind and no override has no place in the text: the cursor stays where it is.
  if (bind === undefined) {
    return undefined;
  }
  const classes = isMap(doc.contents) ? doc.contents.get('classes', true) : undefined;
  if (!isNode(classes) || !classes.range) {
    return undefined;
  }
  let end = classes.range[1];
  while (end > 0 && /\s/.test(text[end - 1])) {
    end--;
  }
  return end;
}

/**
 * The split editor (spec 5.1): the YAML code box on the left, the live diagram on the right, the match report below.
 * Each edit parses the YAML. When it parses, the diagram binds the draft with the result per class, as view mode does;
 * when it does not parse, the diagram keeps the last valid draft and the markers show the errors. A cursor move, after
 * 150 ms, lights the cells of the YAML path under the cursor and zooms to them (spec 5.3). A click on a report entry
 * moves the cursor to its path and lights its cells.
 */
export function SplitEditor({
  options,
  data,
  timeZone,
  fieldConfig,
  replaceVariables,
  onOptionsChange,
  onClose,
}: SplitEditorProps) {
  const theme = useTheme2();
  const opts = withDefaults(options);
  /** The diagram with the writes of the inspector (spec 5.5). The writes go into the draw.io XML and the SVG (D19). */
  const [versions, setVersions] = useState(() => history<Diagram | undefined>(opts.diagram));
  const diagram = versions.present;
  // Apply feedback: shown until the next change of the text or the diagram, also when a change is reverted.
  const [applied, setApplied] = useState(false);
  const [base, setBase] = useState(() => baseRevision(options));
  const [savedText, setSavedText] = useState(() => toYaml(options.config));
  const [savedDiagram, setSavedDiagram] = useState(options.diagram);
  /** The text in the code box. It follows each keystroke. */
  const [text, setText] = useState(() => toYaml(options.config));
  /** The last text that the editor read: the markers, the report and the draft come from it. */
  const [settledText, setSettledText] = useState(text);
  /** The value of the last text that parsed. */
  const [draft, setDraft] = useState<unknown>(options.config);
  const textRef = useRef(text);
  const settledRef = useRef(text);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Read the text now. The timer, a blur, Apply, Ctrl+S and a close call it. */
  const settle = useCallback(() => {
    clearTimeout(settleTimer.current);
    const next = textRef.current;
    if (next === settledRef.current) {
      return;
    }
    settledRef.current = next;
    setSettledText(next);
    const read = readYaml(next);
    if (read.ok) {
      setDraft(read.value);
    }
  }, []);
  const onEdit = useCallback(
    (next: string) => {
      if (next === textRef.current) {
        return;
      }
      textRef.current = next;
      setText(next);
      setApplied(false);
      clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(settle, SETTLE_MS);
    },
    [settle]
  );
  useEffect(() => () => clearTimeout(settleTimer.current), []);
  const checked = useMemo(() => check(settledText), [settledText]);
  const marks = checked.marks;
  const yamlEntries = useMemo(() => readDraft(settledText).entries, [settledText]);

  const cursorTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stage = useStage(stageRef, diagram?.svg);
  // the width options by value: a new options object with the same widths binds nothing again (the tiers array
  // keeps its identity until the option changes)
  const linkWidth = useMemo<LinkWidthOptions>(
    () => ({
      min: opts.linkWidth.min,
      max: opts.linkWidth.max,
      mode: opts.linkWidth.mode,
      tiers: opts.linkWidth.tiers,
    }),
    [opts.linkWidth.min, opts.linkWidth.max, opts.linkWidth.mode, opts.linkWidth.tiers]
  );
  const bindContext = useMemo(
    () =>
      bindContextFor({
        theme,
        fieldThresholds: fieldConfig.defaults.thresholds,
        replaceVariables,
        timeZone,
        linkWidth,
      }),
    [theme, fieldConfig.defaults.thresholds, replaceVariables, timeZone, linkWidth]
  );
  const { validated, bound, patches, cardContext } = useBoundDiagram({
    index: stage.index,
    xml: diagram?.xml,
    config: draft,
    data,
    bindContext,
  });
  const shown = useMemo((): BindResultV4 => ({ ...bound, patches }), [bound, patches]);
  // The edge ends of the inspector (spec 3.8.1): once per diagram, not per open of the inspector.
  const ends = useMemo((): EndContext => endContextOf(diagram?.xml, stage.index), [diagram?.xml, stage.index]);
  const chartLayer = useMemo(
    () => ({ charts: chartUsesV4(bound), bound: shown, ctx: cardContext }),
    [bound, shown, cardContext]
  );
  const entries = useMemo(() => [...yamlEntries, ...bound.report], [yamlEntries, bound.report]);
  // The frames of each query, one array for each refId, for the key suggestions of the inspector.
  const framesByRefId = useMemo(() => {
    const byRef = new Map<string, DataFrame[]>();
    for (const frame of data.series) {
      byRef.set(frame.refId ?? '', [...(byRef.get(frame.refId ?? '') ?? []), frame]);
    }
    return byRef;
  }, [data.series]);
  const counts = useMemo(() => reportCounts(bound, validated.classes), [bound, validated.classes]);

  // The highlight: the cells of the path under the cursor, or the cells of the report entry of the last click.
  const [cursorPath, setCursorPath] = useState<string | null>(null);
  const [entryCells, setEntryCells] = useState<string[] | null>(null);
  // The report tab follows the class at the cursor and the class of a clicked cell.
  const [follow, setFollow] = useState<ReportFollow>();
  const pathCells = useMemo(
    () => (cursorPath ? cellsForPath(cursorPath, bound, validated.classes) : NO_CELLS),
    [cursorPath, bound, validated.classes]
  );
  const lit = entryCells ? { ...NO_CELLS, cells: entryCells } : pathCells;
  // The selected cells of the inspector (spec 5.4, 5.5). The last one is the primary cell.
  const [selected, setSelected] = useState<string[]>([]);
  const selection = useMemo(
    (): StageSelection => ({
      selected,
      primary: selected[selected.length - 1],
      affected: [],
      highlight: lit.cells,
      lighter: lit.lighter,
    }),
    [selected, lit.cells, lit.lighter]
  );

  /**
   * The highlight and the selection are two ways to point at cells. The highlight dims all other cells, also the
   * selected one, so a selection (and Escape, a click on the empty stage, an edit of the diagram) ends the highlight.
   */
  const clearLit = useCallback(() => {
    clearTimeout(cursorTimer.current);
    setEntryCells(null);
    setCursorPath(null);
  }, []);
  const litNow = lit.cells.length + lit.lighter.length > 0;

  // The stage zooms to the highlighted cells when the set changes (spec 5.3).
  const [view, setView] = useState<ViewBox | null>(null);
  const fitIds = useMemo(() => [...lit.cells, ...lit.lighter], [lit.cells, lit.lighter]);
  const fitKey = fitIds.join('\n');
  const lastFit = useRef('');
  useEffect(() => {
    if (fitKey === lastFit.current) {
      return;
    }
    lastFit.current = fitKey;
    const base = stage.base;
    if (fitIds.length && base) {
      // The boxes of the cells come from the layout of the external SVG DOM, so the view is set after the render.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setView(fitCells(stage.index, fitIds, base, Math.max(base.w, base.h) * FIT_MARGIN));
    }
  }, [fitKey, fitIds, stage.index, stage.base]);

  // Both Monaco providers read the latest sources: the draft, the targets, the cells and the frames.
  const source = useMemo(
    (): CompletionSource => ({
      pathAt: (value, offset) => pathAt(readDraft(value).doc, value, offset),
      draft,
      refIds: refIdsOf(data),
      cells: [...stage.index.values()].map((entry) => entry.meta),
      series: (refId) => {
        const snapshot = snapshotV4(data, refId);
        return snapshot.state === 'ready' ? indexSeries(snapshot.frames, refId).series : [];
      },
    }),
    [draft, data, stage.index]
  );
  const sourceRef = useRef(source);
  useEffect(() => {
    sourceRef.current = source;
  }, [source]);
  /** The source with the draft of the text in the box: a keystroke that waits for the read still shows in a completion. */
  const sourceNow = useCallback((): CompletionSource => {
    if (settledRef.current === textRef.current) {
      return sourceRef.current;
    }
    const read = readYaml(textRef.current);
    return read.ok ? { ...sourceRef.current, draft: read.value } : sourceRef.current;
  }, []);

  const [instance, setInstance] = useState<EditorInstance>();
  const onEditorDidMount = useCallback((editor: MonacoEditor, monaco: Monaco) => {
    // The focus starts in the code box (P3.13). Until Monaco loads, the dialog root holds the focus. A focus that the
    // user moved to an element of the dialog stays there.
    const active = document.activeElement;
    const node = editor.getDomNode();
    if (node && (!active || active === document.body || (active !== node && active.contains(node)))) {
      editor.focus();
    }
    setInstance({ editor, monaco });
  }, []);
  useEffect(() => {
    const model = instance?.editor.getModel();
    if (!instance || !model) {
      return;
    }
    const completion = registerCompletion(instance.monaco, model.id, sourceNow);
    const hover = registerHover(instance.monaco, model.id, sourceNow);
    const cursor = instance.editor.onDidChangeCursorPosition((event) => {
      clearTimeout(cursorTimer.current);
      // A move of the editor itself (a report click) keeps the highlight of that click.
      if (event.source === 'api') {
        return;
      }
      cursorTimer.current = setTimeout(() => {
        const value = model.getValue();
        const path = pathAt(readDraft(value).doc, value, model.getOffsetAt(event.position));
        setEntryCells(null);
        setCursorPath(path);
        const next = followOf(path);
        if (next) {
          setFollow(next);
        }
      }, CURSOR_WAIT_MS);
    });
    return () => {
      clearTimeout(cursorTimer.current);
      cursor.dispose();
      completion.dispose();
      hover.dispose();
    };
  }, [instance, sourceNow]);

  useYamlMarkers(instance, MARKER_OWNER, marks);

  /** A click in the report: the cursor goes to the YAML place, and the highlight follows the pick. */
  const onPick = useCallback(
    (pick: ReportPick) => {
      clearTimeout(cursorTimer.current);
      const editor = instance?.editor;
      const model = editor?.getModel();
      const line = pick.kind === 'entry' ? pick.line : undefined;
      if (editor && model && (pick.path || line)) {
        const position = line
          ? { lineNumber: line, column: 1 }
          : model.getPositionAt(rangeOf(readDraft(textRef.current).doc, pick.path!)[0]);
        editor.setPosition(position);
        editor.revealLineInCenter(position.lineNumber);
        editor.focus();
      }
      setEntryCells(pick.kind === 'entry' && pick.cells.length ? pick.cells : null);
      setCursorPath(pick.path ?? null);
    },
    [instance]
  );

  /** A click on a cell selects it and moves the cursor to its class (spec 5.4). Shift adds it or takes it out. */
  const onSelect = useCallback(
    (id: string, { shift }: { shift: boolean }) => {
      clearLit();
      if (shift) {
        setSelected((old) => (old.includes(id) ? old.filter((other) => other !== id) : [...old, id]));
        return;
      }
      setSelected([id]);
      const bind = stage.index.get(id)?.meta.attrs.bind;
      if (bind !== undefined) {
        setFollow({ group: bind });
      }
      const editor = instance?.editor;
      const model = editor?.getModel();
      const offset = cellPlace(textRef.current, id, bind);
      if (editor && model && offset !== undefined) {
        clearTimeout(cursorTimer.current);
        const position = model.getPositionAt(offset);
        editor.setPosition(position);
        editor.revealLineInCenter(position.lineNumber);
      }
    },
    [instance, stage.index, clearLit]
  );
  const onBox = useCallback(
    (ids: string[]) => {
      clearLit();
      setSelected((old) => [...old, ...ids.filter((id) => !old.includes(id))]);
    },
    [clearLit]
  );

  const [writeError, setWriteError] = useState<string>();
  const onWrite = useCallback(
    (cells: CellWrite[]) => {
      if (!diagram) {
        return;
      }
      try {
        const next = setCellAttrs(diagram, cells);
        setVersions((old) => pushVersion(old, next));
        setApplied(false);
        clearLit();
        setWriteError(undefined);
      } catch (error) {
        setWriteError(error instanceof Error ? error.message : String(error));
      }
    },
    [diagram, clearLit]
  );
  const onUndo = useCallback(() => {
    clearLit();
    if (versions.past.length) {
      setApplied(false);
    }
    setVersions(undo);
  }, [clearLit, versions.past.length]);
  const onRedo = useCallback(() => {
    clearLit();
    if (versions.future.length) {
      setApplied(false);
    }
    setVersions(redo);
  }, [clearLit, versions.future.length]);
  const onCloseInspector = useCallback(() => {
    setSelected([]);
    setWriteError(undefined);
  }, []);
  const classNames = useMemo(() => classNamesOf(draft), [draft]);

  const conflict = hasConflict(base, options);
  const dirty = text !== savedText || diagram !== savedDiagram;
  const [discard, setDiscard] = useState(false);
  const requestClose = useCallback(() => {
    settle();
    if (dirty) {
      setDiscard(true);
    } else {
      onClose?.();
    }
  }, [dirty, onClose, settle]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const keys = usePopupKeys({
    id: OVERLAY_ID,
    dialogRef: bodyRef,
    enabled: !!onClose && !discard,
    // The first Escape ends a highlight; the next one closes the popup.
    onEscape: () => (litNow ? clearLit() : requestClose()),
    onUndo,
    onRedo,
  });
  const reload = () => {
    const nextText = toYaml(options.config);
    clearTimeout(cursorTimer.current);
    clearTimeout(settleTimer.current);
    textRef.current = nextText;
    settledRef.current = nextText;
    setText(nextText);
    setSettledText(nextText);
    setDraft(options.config);
    setSavedText(nextText);
    setSavedDiagram(options.diagram);
    setVersions(history(options.diagram));
    setBase(baseRevision(options));
    setApplied(false);
    setSelected([]);
    setCursorPath(null);
    setEntryCells(null);
    setWriteError(undefined);
    setView(null);
    lastFit.current = '';
  };
  // A keystroke that the editor did not read yet.
  const pending = settledText !== text;
  const apply = () => {
    // Apply saves the text in the box, not the text of the last read: the last keystroke is never lost.
    const final = settledText === textRef.current ? checked : check(textRef.current);
    settle();
    if (!onOptionsChange || conflict || !('json' in final)) {
      return;
    }
    const next = { ...options, config: final.json, diagram };
    onOptionsChange({ ...next, config: configUpdate(options.config, final.json) });
    setBase(baseRevision(next));
    setSavedText(textRef.current);
    setSavedDiagram(diagram);
    setApplied(true);
  };

  const read = useMemo(() => readYaml(settledText), [settledText]);
  const emptyConfig = read.ok && isEmptyConfig(read.value);
  const insertStarter = () => {
    if (diagram) {
      onEdit(starterText(diagram, refIdsOf(data)));
      settle();
    }
  };

  const layout = (
    <PopupLayout
      code={
        <CodeEditor
          value={text}
          language="yaml"
          height="100%"
          containerStyles={styles.code}
          showLineNumbers
          showMiniMap={false}
          onChange={onEdit}
          onBlur={settle}
          onSave={settle}
          onEditorDidMount={onEditorDidMount}
        />
      }
      stage={
        <DiagramStage
          stage={stage}
          stageRef={stageRef}
          patches={patches as PatchMap}
          selection={selection}
          onSelect={onSelect}
          onBox={onBox}
          onBackground={clearLit}
          chartLayer={chartLayer}
          hash={diagram?.hash}
          xml={diagram?.xml}
          linkWidth={linkWidthRange(opts.linkWidth)}
          staleColor={panelStaleColor(theme, opts.stale?.color)}
          badges={entryCells ? undefined : lit.badges}
          view={view}
          setView={setView}
        />
      }
      below={
        <div className={styles.below}>
          <div className={styles.report}>
            <MatchReport
              entries={entries}
              counts={counts}
              config={validated.parsed.config}
              onPick={onPick}
              follow={follow}
            />
          </div>
          {selected.length ? (
            <div className={styles.inspector}>
              <InspectorV4
                cellIds={selected}
                index={stage.index}
                ends={ends}
                bound={bound}
                framesByRefId={framesByRefId}
                validated={validated}
                classNames={classNames}
                generated={options.build !== undefined}
                error={writeError}
                onWrite={onWrite}
                onSelectCell={(id) => onSelect(id, { shift: false })}
                onClose={onCloseInspector}
              />
            </div>
          ) : null}
        </div>
      }
    />
  );
  const body = (
    <div ref={bodyRef} className={styles.body} data-testid={onClose ? 'dmap-bindings-popup' : undefined} {...keys}>
      {conflict && (
        <Alert title="The saved panel changed" severity="warning">
          <Button variant="secondary" onClick={reload}>
            Reload
          </Button>
          <Button variant="secondary" onClick={() => setBase(baseRevision(options))}>
            Keep my draft
          </Button>
        </Alert>
      )}
      {emptyConfig && diagram?.svg ? <StarterNotice onInsert={insertStarter} /> : null}
      <div className={styles.layout}>{layout}</div>
      <div className={styles.actions}>
        <Button variant="secondary" disabled={!versions.past.length} onClick={onUndo}>
          Undo
        </Button>
        <Button variant="secondary" disabled={!versions.future.length} onClick={onRedo}>
          Redo
        </Button>
        <Button disabled={!onOptionsChange || conflict || (!pending && !('json' in checked))} onClick={apply}>
          Apply
        </Button>
        <span role="status" aria-live="polite" className={styles.status} data-testid="dmap-apply-status">
          {applied ? 'Applied to the panel. Save the dashboard to keep it.' : ''}
        </span>
      </div>
      {/* Mount the question only while it is open: the Grafana 12.3 Modal names itself on its first mount, and a closed Modal has no title yet. */}
      {discard && (
        <ConfirmModal
          isOpen
          title="Discard changes?"
          body="The draft has changes that are not saved."
          confirmText="Discard"
          dismissText="Cancel"
          onConfirm={() => {
            setDiscard(false);
            onClose?.();
          }}
          onDismiss={() => setDiscard(false)}
        />
      )}
    </div>
  );
  return onClose ? (
    <PluginDialog title="Edit bindings" onDismiss={requestClose} overlayId={OVERLAY_ID}>
      {body}
    </PluginDialog>
  ) : (
    body
  );
}

export interface BindingsPopupProps extends SplitEditorProps {
  onOptionsChange: PanelProps<Options>['onOptionsChange'];
  /** Close the popup and drop the draft. */
  onClose: () => void;
}

const OVERLAY_ID = 'bindings-popup';

/** The bindings popup: the split editor in a modal, with the Esc ownership of `usePopupKeys`. */
export function BindingsPopup(props: BindingsPopupProps) {
  useOverlay(OVERLAY_ID);
  return <SplitEditor {...props} />;
}

const styles = {
  body: css({ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }),
  layout: css({ flex: 1, minHeight: 0 }),
  actions: css({ display: 'flex', gap: 8, padding: 8, alignItems: 'center' }),
  status: css({ opacity: 0.8 }),
  code: css({ height: '100%' }),
  // The report and the inspector scroll on their own. A narrow pane puts the inspector below the report.
  below: css({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
    gridAutoRows: 'minmax(0, 1fr)',
    height: '100%',
  }),
  report: css({ minWidth: 0, overflow: 'auto' }),
  inspector: css({ minWidth: 0, overflow: 'auto' }),
};
