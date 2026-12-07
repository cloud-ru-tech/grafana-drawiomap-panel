import { configUpdate } from '../../config/storedConfig';
import { readConfigText, toYaml, type ConfigRead } from '../../problems/configText';
import type { Diagram, Options } from '../../types';
import { history, pushVersion, redo, undo, type History } from '../history';
import { baseRevision, hasConflict, type BaseRevision } from '../revision';

/** The saved options that a draft reads: the binding config and the diagram. */
type Saved = Pick<Options, 'config' | 'diagram'>;

/**
 * The draft of the bindings editor (ADR 0005): the text of the code box, the diagram with the writes of the inspector,
 * and the saved state that the draft started from. `draftSession` is the only writer.
 */
export interface DraftState {
  /** The text in the code box. It follows each keystroke. */
  text: string;
  /** The last text that the editor read: the markers, the report and the draft come from it. */
  settledText: string;
  /** The read of `settledText`: one parse for the markers, the yaml entries, the JSON to store and the empty state. */
  read: ConfigRead;
  /** The value of the last text that parsed: the diagram binds it. A text that does not parse keeps it. */
  draft: unknown;
  /** The diagram with the writes of the inspector (spec 5.5), and its undo and redo steps. */
  versions: History<Diagram | undefined>;
  /**
   * The saved state that the draft started from: pinned at the open, at each Apply, at a reload and at "Keep my
   * draft".
   */
  base: BaseRevision;
  /** The text and the diagram of the last save (the open or an Apply): the draft is dirty when it differs. */
  savedText: string;
  savedDiagram: Diagram | undefined;
  /** Apply feedback: shown until the next change of the text or the diagram, also when a change is reverted. */
  applied: boolean;
  /** Why the last write of a cell attribute failed; undefined after a write that worked. */
  writeError: string | undefined;
}

export type DraftAction =
  /** A keystroke: the text of the box. The editor reads it later (`settle`). */
  | { type: 'edit'; text: string }
  /** Read the text now: the timer after the last keystroke, a blur, Ctrl+S, Apply and a close. */
  | { type: 'settle' }
  /** The inspector wrote cell attributes: the new diagram is a new version. */
  | { type: 'writeCells'; diagram: Diagram }
  | { type: 'writeFailed'; error: string }
  | { type: 'clearWriteError' }
  | { type: 'undo' }
  | { type: 'redo' }
  /** Apply wrote the draft to the panel options `options` (the ones before the write). */
  | { type: 'apply'; options: Saved }
  /** Drop the draft and start again from the saved options. */
  | { type: 'reload'; options: Saved }
  /** Keep the draft over saved options that changed: they are the new base. */
  | { type: 'keepDraft'; options: Saved };

/** The draft of the bindings editor when it opens on the saved options: nothing to save, no undo step. */
export function openDraft(options: Saved): DraftState {
  const text = toYaml(options.config);
  return {
    text,
    settledText: text,
    read: readConfigText(text),
    draft: options.config,
    versions: history(options.diagram),
    base: baseRevision(options),
    savedText: text,
    savedDiagram: options.diagram,
    applied: false,
    writeError: undefined,
  };
}

/** The draft differs from the last save: a close asks before it drops it. */
export const isDirty = (state: DraftState): boolean =>
  state.text !== state.savedText || state.versions.present !== state.savedDiagram;

/** A keystroke that the editor did not read yet. */
export const isPending = (state: DraftState): boolean => state.settledText !== state.text;

/** The saved diagram or the saved config changed under the draft (ADR 0005). */
export const hasSessionConflict = (state: DraftState, options: Saved): boolean => hasConflict(state.base, options);

/**
 * Apply can run: the host takes a write, the saved options did not change under the draft, and the text has JSON to
 * store. A keystroke that waits for the read counts as possible JSON: Apply reads the text first.
 */
export function canApply(state: DraftState, options: Saved, hasOnChange: boolean): boolean {
  return hasOnChange && !hasSessionConflict(state, options) && (isPending(state) || 'json' in state.read);
}

/** The state after a read of the text in the box. The same state when the editor read this text already. */
function settled(state: DraftState): DraftState {
  if (!isPending(state)) {
    return state;
  }
  const read = readConfigText(state.text);
  return { ...state, settledText: state.text, read, draft: read.ok ? read.value : state.draft };
}

/**
 * What an Apply of the draft gives to Grafana, or undefined when it must not write: a conflict, or a text with no
 * JSON to store. It reads the text in the box first, not the text of the last read, so the last keystroke is never
 * lost. The config has an explicit `undefined` for each removed key: Grafana merges an options update key by key
 * (`configUpdate`).
 */
export function applyUpdate<T extends Saved>(state: DraftState, options: T): T | undefined {
  const final = settled(state);
  if (hasSessionConflict(final, options) || !('json' in final.read)) {
    return undefined;
  }
  return { ...options, config: configUpdate(options.config, final.read.json), diagram: final.versions.present };
}

/**
 * The state machine of the draft. Each action gives the next state, and the same state when nothing changes. It calls
 * no host: the caller gives `applyUpdate` to Grafana and then sends `apply`.
 */
export function draftSession(state: DraftState, action: DraftAction): DraftState {
  switch (action.type) {
    case 'edit':
      return action.text === state.text ? state : { ...state, text: action.text, applied: false };
    case 'settle':
      return settled(state);
    case 'writeCells':
      return {
        ...state,
        versions: pushVersion(state.versions, action.diagram),
        applied: false,
        writeError: undefined,
      };
    case 'writeFailed':
      return { ...state, writeError: action.error };
    case 'clearWriteError':
      return state.writeError === undefined ? state : { ...state, writeError: undefined };
    case 'undo':
      return state.versions.past.length ? { ...state, versions: undo(state.versions), applied: false } : state;
    case 'redo':
      return state.versions.future.length ? { ...state, versions: redo(state.versions), applied: false } : state;
    case 'apply': {
      // the text in the box is read first: the last keystroke is part of what Apply saves
      const final = settled(state);
      if (hasSessionConflict(final, action.options) || !('json' in final.read)) {
        return final;
      }
      const diagram = final.versions.present;
      return {
        ...final,
        // the options as Grafana has them after the write: the next conflict check compares with them
        base: baseRevision({ config: final.read.json, diagram }),
        savedText: final.text,
        savedDiagram: diagram,
        applied: true,
      };
    }
    case 'reload':
      return openDraft(action.options);
    case 'keepDraft':
      return { ...state, base: baseRevision(action.options) };
  }
}
