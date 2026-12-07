import { describe, expect, it } from 'vitest';
import { grafanaUpdate, saveOptions } from '../../fixtures/grafanaOptions';
import { toYaml } from '../../problems/configText';
import type { Diagram, Options } from '../../types';
import { baseRevision } from '../revision';
import {
  applyUpdate,
  canApply,
  draftSession,
  hasSessionConflict,
  isDirty,
  isPending,
  openDraft,
  type DraftAction,
  type DraftState,
} from './draftSession';

const diagramOf = (hash: string): Diagram => ({ xml: '<mxfile/>', svg: '<svg/>', hash, updatedAt: '' });
const CONFIG = {
  version: 4,
  classes: {
    dev: { match: { key: 'job' }, status: 'up' },
    sw: { match: { key: 'job' }, status: 'up' },
  },
  overrides: {},
};
const saved = (config: unknown = CONFIG, diagram: Diagram | undefined = diagramOf('d1')) =>
  ({ config, diagram, linkWidth: { min: 2, max: 10 } }) as unknown as Options;

const lines = (...text: string[]) => [...text, ''].join('\n');
/** The text of CONFIG with no class `sw`. */
const ONE_CLASS = lines(
  'version: 4',
  'classes:',
  '  dev:',
  '    match: { key: job }',
  '    status: up',
  'overrides: {}'
);
const BROKEN = lines('version: 4', 'classes:', '  dev: {');

/** A state that nothing may write: an action that changed its input would throw. */
const frozen = (state: DraftState): DraftState => {
  Object.freeze(state.versions.past);
  Object.freeze(state.versions.future);
  Object.freeze(state.versions);
  Object.freeze(state.base);
  return Object.freeze(state);
};
const run = (state: DraftState, ...actions: DraftAction[]) =>
  actions.reduce((s, action) => draftSession(frozen(s), action), state);
const edit = (text: string): DraftAction => ({ type: 'edit', text });
const SETTLE: DraftAction = { type: 'settle' };

describe('openDraft', () => {
  it('starts from the saved options: the text is their YAML, nothing waits and nothing is dirty', () => {
    const options = saved();
    const state = openDraft(options);
    expect(state.text).toBe(toYaml(CONFIG));
    expect(state.settledText).toBe(state.text);
    expect(state.savedText).toBe(state.text);
    expect(state.read.ok).toBe(true);
    expect(state.read.marks).toEqual([]);
    // the diagram binds the stored config itself until the first read of an edit
    expect(state.draft).toBe(CONFIG);
    expect(state.versions).toEqual({ past: [], present: options.diagram, future: [] });
    expect(state.savedDiagram).toBe(options.diagram);
    expect(state.base).toEqual(baseRevision(options));
    expect(state.applied).toBe(false);
    expect(state.writeError).toBeUndefined();
    expect(isDirty(state)).toBe(false);
    expect(isPending(state)).toBe(false);
    expect(hasSessionConflict(state, options)).toBe(false);
  });

  it('opens on no config and no diagram: an empty text that is an empty config', () => {
    const state = openDraft({});
    expect(state.text).toBe('');
    expect(state.read.empty).toBe(true);
    expect(state.versions.present).toBeUndefined();
    expect(isDirty(state)).toBe(false);
  });
});

describe('edit and settle', () => {
  it('a keystroke changes the text only: the read and the draft wait', () => {
    const start = openDraft(saved());
    const state = run(start, edit(ONE_CLASS));
    expect(state.text).toBe(ONE_CLASS);
    expect(state.settledText).toBe(start.text);
    expect(state.read).toBe(start.read);
    expect(state.draft).toBe(start.draft);
    expect(isPending(state)).toBe(true);
    expect(isDirty(state)).toBe(true);
  });

  it('the same text is no change: the same state object', () => {
    const start = openDraft(saved());
    expect(run(start, edit(start.text))).toBe(start);
  });

  it('settle reads the text in the box: the read, the draft and the settled text are of that text', () => {
    const state = run(openDraft(saved()), edit(ONE_CLASS), SETTLE);
    expect(state.settledText).toBe(ONE_CLASS);
    expect(isPending(state)).toBe(false);
    expect(state.read.ok).toBe(true);
    expect(state.draft).toBe(state.read.value);
    expect(state.draft).toEqual({ version: 4, classes: { dev: CONFIG.classes.dev }, overrides: {} });
  });

  it('settle reads a text once: a second settle gives the same state and the same read', () => {
    const state = run(openDraft(saved()), edit(ONE_CLASS), SETTLE);
    expect(run(state, SETTLE)).toBe(state);
    // nothing to read at the open either
    const start = openDraft(saved());
    expect(run(start, SETTLE)).toBe(start);
  });

  it('only the last text of some keystrokes is read', () => {
    const state = run(openDraft(saved()), edit(BROKEN), edit('version'), edit(ONE_CLASS), SETTLE);
    expect(state.read.marks).toEqual([]);
    expect(state.settledText).toBe(ONE_CLASS);
  });

  it('a text that does not parse keeps the last valid draft and shows its errors', () => {
    const valid = run(openDraft(saved()), edit(ONE_CLASS), SETTLE);
    const state = run(valid, edit(BROKEN), SETTLE);
    expect(state.read.ok).toBe(false);
    expect(state.read.marks.length).toBeGreaterThan(0);
    expect(state.read.yamlEntries.length).toBeGreaterThan(0);
    expect(state.draft).toBe(valid.draft);
    // the next text that parses is the draft again
    const again = run(state, edit(toYaml(CONFIG)), SETTLE);
    expect(again.draft).toEqual(CONFIG);
  });

  it('a text that parses with an invalid envelope is the draft, with no JSON to store', () => {
    const state = run(openDraft(saved()), edit(lines('version: 4', 'classes: []')), SETTLE);
    expect(state.draft).toEqual({ version: 4, classes: [] });
    expect('json' in state.read).toBe(false);
  });
});

describe('the diagram versions', () => {
  const d2 = diagramOf('d2');
  const d3 = diagramOf('d3');

  it('a write of cell attributes is a new version: the draft is dirty and has one undo step', () => {
    const start = openDraft(saved());
    const state = run(start, { type: 'writeCells', diagram: d2 });
    expect(state.versions).toEqual({ past: [start.versions.present], present: d2, future: [] });
    expect(isDirty(state)).toBe(true);
    // the text did not change
    expect(state.text).toBe(start.text);
    expect(state.read).toBe(start.read);
  });

  it('a write that fails keeps the diagram and tells why; the next write that works clears it', () => {
    const start = openDraft(saved());
    const failed = run(start, { type: 'writeFailed', error: 'The cell is gone.' });
    expect(failed.writeError).toBe('The cell is gone.');
    expect(failed.versions).toBe(start.versions);
    expect(isDirty(failed)).toBe(false);
    expect(run(failed, { type: 'writeCells', diagram: d2 }).writeError).toBeUndefined();
  });

  it('clearWriteError drops the error and nothing else; with no error it is no change', () => {
    const start = openDraft(saved());
    const failed = run(start, { type: 'writeFailed', error: 'no' });
    expect(run(failed, { type: 'clearWriteError' })).toEqual(start);
    expect(run(start, { type: 'clearWriteError' })).toBe(start);
  });

  it('undo and redo move through the versions', () => {
    const start = openDraft(saved());
    const d1 = start.versions.present;
    const two = run(start, { type: 'writeCells', diagram: d2 }, { type: 'writeCells', diagram: d3 });
    const back = run(two, { type: 'undo' });
    expect(back.versions).toEqual({ past: [d1], present: d2, future: [d3] });
    expect(run(back, { type: 'redo' }).versions).toEqual(two.versions);
    // a write after an undo drops the redo steps
    const d4 = diagramOf('d4');
    expect(run(back, { type: 'writeCells', diagram: d4 }).versions).toEqual({
      past: [d1, d2],
      present: d4,
      future: [],
    });
  });

  it('undo back to the saved diagram is not dirty any more', () => {
    const state = run(openDraft(saved()), { type: 'writeCells', diagram: d2 }, { type: 'undo' });
    expect(isDirty(state)).toBe(false);
  });

  it('undo with no step and redo with no step are no change', () => {
    const start = openDraft(saved());
    expect(run(start, { type: 'undo' })).toBe(start);
    expect(run(start, { type: 'redo' })).toBe(start);
    const one = run(start, { type: 'writeCells', diagram: d2 });
    expect(run(one, { type: 'redo' })).toBe(one);
  });
});

describe('apply', () => {
  /** The options that Grafana has after it merged an Apply (`VizPanel.onOptionsChange`), as the dashboard saves them. */
  const afterWrite = (options: Options, update: Options | undefined) => {
    expect(update).toBeDefined();
    const merged = grafanaUpdate(options as never, 'config', update!.config);
    return saveOptions({ ...merged, diagram: update!.diagram }) as Options;
  };

  it('saves the text in the box, not the text of the last read: the last keystroke is not lost', () => {
    const options = saved();
    // the keystroke waits for the read when Apply comes
    const pending = run(openDraft(options), edit(ONE_CLASS));
    expect(isPending(pending)).toBe(true);
    expect(canApply(pending, options, true)).toBe(true);
    const update = applyUpdate(pending, options);
    expect(update?.config).toEqual({
      version: 4,
      classes: { dev: CONFIG.classes.dev, sw: undefined },
      overrides: {},
    });
    const state = run(pending, { type: 'apply', options });
    expect(state.settledText).toBe(ONE_CLASS);
    expect(state.savedText).toBe(ONE_CLASS);
    expect(state.draft).toEqual({ version: 4, classes: { dev: CONFIG.classes.dev }, overrides: {} });
    expect(state.applied).toBe(true);
    expect(isDirty(state)).toBe(false);
    expect(isPending(state)).toBe(false);
  });

  it('writes an explicit undefined for each removed key, so the Grafana merge drops it (ADR 0005)', () => {
    const options = saved({
      version: 4,
      classes: { dev: { match: { key: 'job' }, status: 'up', rows: [{ query: 'A' }, { query: 'B' }] }, sw: {} },
    });
    const text = lines('version: 4', 'classes:', '  dev:', '    match: { key: job }', '    rows:', '      - query: C');
    const state = run(openDraft(options), edit(text), SETTLE);
    const update = applyUpdate(state, options);
    const config = update?.config as { classes: Record<string, Record<string, unknown>> };
    // a removed class and a removed field are own keys with the value undefined
    expect(Object.hasOwn(config.classes, 'sw')).toBe(true);
    expect(config.classes.sw).toBeUndefined();
    expect(Object.hasOwn(config.classes.dev, 'status')).toBe(true);
    expect(config.classes.dev.status).toBeUndefined();
    // a list replaces as a whole
    expect(config.classes.dev.rows).toEqual([{ query: 'C' }]);
    // what Grafana stores has no ghost of the removed keys
    expect(afterWrite(options, update).config).toEqual({
      version: 4,
      classes: { dev: { match: { key: 'job' }, rows: [{ query: 'C' }] } },
    });
    // the other options go through as they are
    expect(update?.linkWidth).toBe(options.linkWidth);
  });

  it('applies the config and the diagram together, and pins the written state as the new base', () => {
    const options = saved();
    const d2 = diagramOf('d2');
    const state = run(openDraft(options), { type: 'writeCells', diagram: d2 }, edit(ONE_CLASS), SETTLE);
    const update = applyUpdate(state, options);
    expect(update?.diagram).toBe(d2);
    const next = run(state, { type: 'apply', options });
    expect(next.savedDiagram).toBe(d2);
    expect(next.applied).toBe(true);
    // the options that come back from Grafana are no conflict, and the next Apply is possible
    const stored = afterWrite(options, update);
    expect(hasSessionConflict(next, stored)).toBe(false);
    expect(canApply(next, stored, true)).toBe(true);
    // the undo steps stay: an undo after Apply is a new change to apply
    const undone = run(next, { type: 'undo' });
    expect(undone.versions.present).toBe(options.diagram);
    expect(isDirty(undone)).toBe(true);
    expect(undone.applied).toBe(false);
  });

  it('a conflict blocks Apply: the saved config changed under the draft', () => {
    const options = saved();
    const state = run(openDraft(options), edit(ONE_CLASS));
    const changed = saved({ ...CONFIG, freshness: '5m' });
    expect(hasSessionConflict(state, changed)).toBe(true);
    expect(canApply(state, changed, true)).toBe(false);
    expect(applyUpdate(state, changed)).toBeUndefined();
    const next = run(state, { type: 'apply', options: changed });
    // the text is read, and nothing counts as saved
    expect(next.settledText).toBe(ONE_CLASS);
    expect(next.applied).toBe(false);
    expect(next.base).toBe(state.base);
    expect(next.savedText).toBe(state.savedText);
    expect(isDirty(next)).toBe(true);
  });

  it('a conflict blocks Apply: the saved diagram changed under the draft', () => {
    const options = saved();
    const state = openDraft(options);
    const changed = saved(CONFIG, diagramOf('other'));
    expect(hasSessionConflict(state, changed)).toBe(true);
    expect(applyUpdate(state, changed)).toBeUndefined();
    expect(run(state, { type: 'apply', options: changed })).toBe(state);
  });

  it('saved options with another key order are no conflict', () => {
    const state = openDraft(saved());
    const reordered = saved({ overrides: {}, classes: { sw: CONFIG.classes.sw, dev: CONFIG.classes.dev }, version: 4 });
    expect(hasSessionConflict(state, reordered)).toBe(false);
    expect(applyUpdate(state, reordered)).toBeDefined();
  });

  it('a text that does not parse is read and not applied', () => {
    const options = saved();
    const state = run(openDraft(options), edit(BROKEN));
    // before the read Apply is possible: it reads the text first
    expect(canApply(state, options, true)).toBe(true);
    expect(applyUpdate(state, options)).toBeUndefined();
    const next = run(state, { type: 'apply', options });
    expect(next.read.ok).toBe(false);
    expect(next.applied).toBe(false);
    expect(canApply(next, options, true)).toBe(false);
    expect(isDirty(next)).toBe(true);
  });

  it('an invalid envelope is not applied; an item error is (spec 5.0)', () => {
    const options = saved();
    const envelope = run(openDraft(options), edit(lines('version: 3', 'classes: {}')), SETTLE);
    expect(canApply(envelope, options, true)).toBe(false);
    expect(applyUpdate(envelope, options)).toBeUndefined();
    expect(run(envelope, { type: 'apply', options }).applied).toBe(false);

    const item = run(openDraft(options), edit(lines('version: 4', 'classes:', '  dev:', '    colour: red')), SETTLE);
    expect(item.read.marks).toHaveLength(1);
    expect(canApply(item, options, true)).toBe(true);
    expect(run(item, { type: 'apply', options }).applied).toBe(true);
  });

  it('a host that takes no write cannot apply', () => {
    const options = saved();
    expect(canApply(openDraft(options), options, false)).toBe(false);
    expect(canApply(run(openDraft(options), edit(ONE_CLASS)), options, false)).toBe(false);
  });

  it('the applied mark holds until the next change of the text or the diagram, also a reverted one', () => {
    const options = saved();
    const applied = run(openDraft(options), edit(ONE_CLASS), { type: 'apply', options });
    expect(applied.applied).toBe(true);
    // a read, a failed write and an undo with no step change nothing
    expect(run(applied, SETTLE).applied).toBe(true);
    expect(run(applied, { type: 'writeFailed', error: 'no' }).applied).toBe(true);
    expect(run(applied, { type: 'undo' }).applied).toBe(true);
    expect(run(applied, { type: 'redo' }).applied).toBe(true);
    // a keystroke, also one that types the saved text again
    const typed = run(applied, edit(`${ONE_CLASS}#`), edit(ONE_CLASS));
    expect(typed.applied).toBe(false);
    expect(isDirty(typed)).toBe(false);
    // a write of a cell attribute, an undo and a redo that move
    const written = run(applied, { type: 'writeCells', diagram: diagramOf('d2') });
    expect(written.applied).toBe(false);
    const reapplied = run(written, { type: 'apply', options: saved(applied.draft, options.diagram) });
    expect(reapplied.applied).toBe(true);
    const undone = run(reapplied, { type: 'undo' });
    expect(undone.applied).toBe(false);
    // the saved options have the applied diagram now; the undone one is applied, then a redo moves away from it
    const undoneApplied = run(undone, { type: 'apply', options: saved(applied.draft, diagramOf('d2')) });
    expect(undoneApplied.applied).toBe(true);
    expect(run(undoneApplied, { type: 'redo' }).applied).toBe(false);
  });
});

describe('reload and keepDraft', () => {
  it('reload drops every part of the draft in one step: the state of a popup that opens on the saved options', () => {
    const options = saved();
    const dirty = run(
      openDraft(options),
      { type: 'writeCells', diagram: diagramOf('d2') },
      { type: 'writeCells', diagram: diagramOf('d3') },
      { type: 'undo' },
      edit(ONE_CLASS),
      { type: 'apply', options },
      { type: 'writeFailed', error: 'no' },
      // a keystroke that the editor did not read
      edit(BROKEN)
    );
    expect(dirty.applied).toBe(false);
    const changed = saved({ ...CONFIG, freshness: '5m' }, diagramOf('other'));
    expect(hasSessionConflict(dirty, changed)).toBe(true);
    const state = run(dirty, { type: 'reload', options: changed });
    const fresh = openDraft(changed);
    // the YAML tree is a new object of the same text
    expect({ ...state, read: { ...state.read, doc: null } }).toEqual({ ...fresh, read: { ...fresh.read, doc: null } });
    expect(state.text).toBe(toYaml(changed.config));
    expect(state.draft).toBe(changed.config);
    expect(state.versions).toEqual({ past: [], present: changed.diagram, future: [] });
    expect(state.writeError).toBeUndefined();
    expect(isDirty(state)).toBe(false);
    expect(isPending(state)).toBe(false);
    expect(hasSessionConflict(state, changed)).toBe(false);
    expect(run(state, { type: 'undo' })).toBe(state);
  });

  it('keepDraft pins the changed saved options as the base and keeps the draft: Apply then overwrites them', () => {
    const options = saved();
    const d2 = diagramOf('d2');
    const draft = run(openDraft(options), { type: 'writeCells', diagram: d2 }, edit(ONE_CLASS), SETTLE);
    const changed = saved({ ...CONFIG, freshness: '5m' }, diagramOf('other'));
    expect(canApply(draft, changed, true)).toBe(false);
    const kept = run(draft, { type: 'keepDraft', options: changed });
    expect(kept.base).toEqual(baseRevision(changed));
    expect({ ...kept, base: draft.base }).toEqual(draft);
    expect(hasSessionConflict(kept, changed)).toBe(false);
    expect(isDirty(kept)).toBe(true);
    expect(canApply(kept, changed, true)).toBe(true);
    // the write removes the key that the other edit added
    const update = applyUpdate(kept, changed);
    expect(update?.config).toEqual({
      version: 4,
      freshness: undefined,
      classes: { dev: CONFIG.classes.dev, sw: undefined },
      overrides: {},
    });
    expect(update?.diagram).toBe(d2);
  });
});
