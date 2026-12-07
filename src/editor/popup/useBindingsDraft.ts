import { useCallback, useEffect, useRef, useState } from 'react';
import type { PanelProps } from '@grafana/data';
import type { Document } from 'yaml';
import { readYaml } from '../../config/yamlConfig';
import type { Options } from '../../types';
import { setCellAttrs } from '../setCellAttrs';
import { applyUpdate, draftSession, openDraft, type DraftAction, type DraftState } from './draftSession';

/**
 * The editor waits this long after the last keystroke, then reads the text: the draft, the markers, the report and the
 * bind. A blur, Apply, Ctrl+S and a close read the text at once. The draft reaches the host only through Apply, which
 * reads the text first, so the wait never hides a keystroke from a save. (`ConfigYamlEditor` does not wait: Grafana
 * reads its value at the start of a save, with no blur before.)
 */
export const SETTLE_MS = 150;

/** The cell attributes that the inspector writes: `setCellAttrs` puts them into the diagram. */
type CellWrites = Parameters<typeof setCellAttrs>[1];

/**
 * The draft of the bindings editor as React state: the state machine of `draftSession`, the wait after a keystroke,
 * the write of cell attributes into the diagram and the write of an Apply to the panel options.
 *
 * `state` is the state of the render. An event handler that needs the state after its own action reads `now()`: an
 * action writes it at once, before React renders.
 */
export function useBindingsDraft(options: Options, onOptionsChange?: PanelProps<Options>['onOptionsChange']) {
  const [state, setState] = useState(() => openDraft(options));
  const latest = useRef(state);
  const run = useCallback((action: DraftAction): DraftState => {
    const next = draftSession(latest.current, action);
    if (next !== latest.current) {
      latest.current = next;
      setState(next);
    }
    return next;
  }, []);
  const now = useCallback(() => latest.current, []);

  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  /** Read the text now. The timer, a blur, Ctrl+S and a close call it. */
  const settle = useCallback(() => {
    clearTimeout(timer.current);
    run({ type: 'settle' });
  }, [run]);
  const edit = useCallback(
    (text: string) => {
      if (text === latest.current.text) {
        return;
      }
      run({ type: 'edit', text });
      clearTimeout(timer.current);
      timer.current = setTimeout(settle, SETTLE_MS);
    },
    [run, settle]
  );

  /** Writes cell attributes into the diagram of the draft. False when there is no diagram or the write failed. */
  const writeCells = useCallback(
    (cells: CellWrites): boolean => {
      const diagram = latest.current.versions.present;
      if (!diagram) {
        return false;
      }
      try {
        run({ type: 'writeCells', diagram: setCellAttrs(diagram, cells) });
        return true;
      } catch (error) {
        run({ type: 'writeFailed', error: error instanceof Error ? error.message : String(error) });
        return false;
      }
    },
    [run]
  );
  const clearWriteError = useCallback(() => void run({ type: 'clearWriteError' }), [run]);
  const undo = useCallback(() => void run({ type: 'undo' }), [run]);
  const redo = useCallback(() => void run({ type: 'redo' }), [run]);

  /** Apply: read the text in the box, then give the config and the diagram to the panel together (ADR 0005). */
  const apply = useCallback(() => {
    clearTimeout(timer.current);
    const update = applyUpdate(run({ type: 'settle' }), options);
    if (!onOptionsChange || !update) {
      return;
    }
    onOptionsChange(update);
    run({ type: 'apply', options });
  }, [run, options, onOptionsChange]);
  const reload = useCallback(() => {
    clearTimeout(timer.current);
    run({ type: 'reload', options });
  }, [run, options]);
  const keepDraft = useCallback(() => void run({ type: 'keepDraft', options }), [run, options]);

  /**
   * The YAML tree of a text of the box: the tree of the last read when the editor read this text, else one parse of
   * the text (a keystroke that waits for the read).
   */
  const docOf = useCallback((text: string): Document => {
    const { settledText, read } = latest.current;
    return text === settledText ? read.doc : readYaml(text).doc;
  }, []);
  /** The value of the text in the box now: a keystroke that waits for the read still shows in a completion. */
  const draftNow = useCallback((): unknown => {
    const { text, settledText, draft } = latest.current;
    if (text === settledText) {
      return draft;
    }
    const read = readYaml(text);
    return read.ok ? read.value : draft;
  }, []);

  return {
    state,
    now,
    edit,
    settle,
    writeCells,
    clearWriteError,
    undo,
    redo,
    apply,
    reload,
    keepDraft,
    docOf,
    draftNow,
  };
}
