import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toYaml } from '../../problems/configText';
import type { Options } from '../../types';
import { isDirty, isPending } from './draftSession';
import { SETTLE_MS, useBindingsDraft } from './useBindingsDraft';

const CONFIG = { version: 4, classes: { dev: { match: { key: 'job' }, status: 'up' }, sw: { status: 'up' } } };
const ONE_CLASS = 'version: 4\nclasses:\n  dev:\n    match: { key: job }\n    status: up\n';
const XML =
  '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
  '<object id="a" bind="dev" key="a"><mxCell parent="1" vertex="1"/></object></root></mxGraphModel>';
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg"><g data-cell-id="a" data-meta-bind="dev" data-meta-key="a"/></svg>';
const saved = (config: unknown = CONFIG): Options =>
  ({ config, diagram: { xml: XML, svg: SVG, hash: 'd1', updatedAt: '' }, build: 'demo-build' }) as unknown as Options;

type Change = (options: Options) => void;
function mount(options = saved(), onOptionsChange = vi.fn<Change>()) {
  const hook = renderHook((props: { options: Options }) => useBindingsDraft(props.options, onOptionsChange), {
    initialProps: { options },
  });
  return { hook, onOptionsChange, draft: () => hook.result.current };
}

describe('useBindingsDraft', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the text SETTLE_MS after the last keystroke; a keystroke starts the wait again', () => {
    const { draft } = mount();
    act(() => draft().edit('version'));
    act(() => vi.advanceTimersByTime(SETTLE_MS - 1));
    act(() => draft().edit(ONE_CLASS));
    act(() => vi.advanceTimersByTime(SETTLE_MS - 1));
    expect(draft().state.text).toBe(ONE_CLASS);
    expect(isPending(draft().state)).toBe(true);
    expect(draft().state.draft).toBe(CONFIG);
    act(() => vi.advanceTimersByTime(1));
    expect(isPending(draft().state)).toBe(false);
    expect(draft().state.draft).toEqual({ version: 4, classes: { dev: CONFIG.classes.dev } });
  });

  it('settle reads the text at once and stops the wait; the state of now is there before the render', () => {
    const { draft } = mount();
    act(() => {
      draft().edit(ONE_CLASS);
      // an event handler of the same task: the render has not run
      expect(draft().state.text).toBe(toYaml(CONFIG));
      expect(draft().now().text).toBe(ONE_CLASS);
      draft().settle();
      expect(isPending(draft().now())).toBe(false);
    });
    const read = draft().state.read;
    act(() => vi.advanceTimersByTime(SETTLE_MS * 2));
    expect(draft().state.read).toBe(read);
  });

  it('Apply gives the last keystroke and the diagram to the panel in one update, with undefined for a removed key', () => {
    const options = saved();
    const { draft, onOptionsChange } = mount(options);
    act(() => {
      expect(draft().writeCells([{ id: 'a', attrs: { key: 'demo-new' } }])).toBe(true);
    });
    act(() => {
      draft().edit(ONE_CLASS);
      draft().apply();
    });
    expect(onOptionsChange).toHaveBeenCalledTimes(1);
    const update = onOptionsChange.mock.calls[0][0];
    expect(update.config).toEqual({ version: 4, classes: { dev: CONFIG.classes.dev, sw: undefined } });
    expect(update.diagram?.xml).toContain('key="demo-new"');
    expect(update.diagram).toBe(draft().state.versions.present);
    expect(update.build).toBe('demo-build');
    expect(draft().state.applied).toBe(true);
    expect(isDirty(draft().state)).toBe(false);
    // the wait of the keystroke is over: the timer reads nothing again
    const read = draft().state.read;
    act(() => vi.advanceTimersByTime(SETTLE_MS * 2));
    expect(draft().state.read).toBe(read);
  });

  it('Apply writes nothing over a conflict or a text with no JSON, and nothing without a host', () => {
    const options = saved();
    const { draft, hook, onOptionsChange } = mount(options);
    act(() => {
      draft().edit('version: 4\nclasses: [\n');
      draft().apply();
    });
    expect(onOptionsChange).not.toHaveBeenCalled();
    expect(draft().state.applied).toBe(false);
    expect(draft().state.read.ok).toBe(false);
    // the saved options change under a valid draft
    act(() => draft().edit(ONE_CLASS));
    hook.rerender({ options: saved({ ...CONFIG, freshness: '5m' }) });
    act(() => draft().apply());
    expect(onOptionsChange).not.toHaveBeenCalled();
    // "Keep my draft" takes the new saved options as the base
    act(() => draft().keepDraft());
    act(() => draft().apply());
    expect(onOptionsChange).toHaveBeenCalledTimes(1);

    // a host that takes no write: Apply reads the text and saves nothing
    const noHost = renderHook(() => useBindingsDraft(options));
    act(() => {
      noHost.result.current.edit(ONE_CLASS);
      noHost.result.current.apply();
    });
    expect(isPending(noHost.result.current.state)).toBe(false);
    expect(noHost.result.current.state.applied).toBe(false);
  });

  it('a write of cell attributes that fails keeps the diagram and tells why', () => {
    const { draft } = mount();
    const before = draft().state.versions;
    act(() => {
      expect(draft().writeCells([{ id: 'gone', attrs: { key: 'x' } }])).toBe(false);
    });
    expect(draft().state.writeError).toBe('Cell id is not on page 1: gone');
    expect(draft().state.versions).toBe(before);
    act(() => draft().clearWriteError());
    expect(draft().state.writeError).toBeUndefined();
    // a write that works is one undo step
    act(() => void draft().writeCells([{ id: 'a', attrs: { key: 'b' } }]));
    expect(draft().state.versions.past).toHaveLength(1);
    act(() => draft().undo());
    expect(draft().state.versions.present).toBe(before.present);
    act(() => draft().redo());
    expect(draft().state.versions.present?.xml).toContain('key="b"');
  });

  it('reload drops the draft and its wait, and reads the saved options of now', () => {
    const { draft, hook } = mount();
    act(() => void draft().writeCells([{ id: 'a', attrs: { key: 'b' } }]));
    act(() => draft().edit('version: 4\nclasses: [\n'));
    const changed = saved({ ...CONFIG, freshness: '5m' });
    hook.rerender({ options: changed });
    act(() => draft().reload());
    act(() => vi.advanceTimersByTime(SETTLE_MS * 2));
    expect(draft().state.text).toBe(toYaml(changed.config));
    expect(draft().state.read.ok).toBe(true);
    expect(draft().state.versions).toEqual({ past: [], present: changed.diagram, future: [] });
    expect(isDirty(draft().state)).toBe(false);
  });

  it('gives the tree and the value of the text in the box: of the last read, or of one parse of a waiting keystroke', () => {
    const { draft } = mount();
    const text = draft().state.text;
    expect(draft().docOf(text)).toBe(draft().state.read.doc);
    expect(draft().draftNow()).toBe(CONFIG);
    act(() => draft().edit(ONE_CLASS));
    // the keystroke waits: its tree and its value come from a parse of it, the state keeps the last read
    expect(draft().docOf(ONE_CLASS)).not.toBe(draft().state.read.doc);
    expect(draft().docOf(ONE_CLASS).toJS()).toEqual({ version: 4, classes: { dev: CONFIG.classes.dev } });
    expect(draft().draftNow()).toEqual({ version: 4, classes: { dev: CONFIG.classes.dev } });
    expect(draft().docOf(text)).toBe(draft().state.read.doc);
    // a waiting text that does not parse keeps the last draft
    act(() => draft().edit('classes: [\n'));
    expect(draft().draftNow()).toBe(CONFIG);
    act(() => draft().settle());
    expect(draft().docOf('classes: [\n')).toBe(draft().state.read.doc);
  });

  it('the wait ends with the unmount', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { draft, hook } = mount();
    act(() => draft().edit(ONE_CLASS));
    hook.unmount();
    act(() => vi.advanceTimersByTime(SETTLE_MS * 2));
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
