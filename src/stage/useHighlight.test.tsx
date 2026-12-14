import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { buildCellIndex } from '../render/svgStage';
import type { PatchMap } from '../types';
import { useHighlight } from './useHighlight';
import type { Stage } from './useStage';

/** A complete stage of a small portograph diagram: two nodes in two racks, one link between them. */
function stageOf(racks: { a: string; b: string }): Stage {
  const host = document.createElement('div');
  host.innerHTML =
    `<svg xmlns="http://www.w3.org/2000/svg"><g data-cell-id="0" data-meta-pg-schema="1"></g>` +
    `<g data-cell-id="pg-node~a" data-meta-pg-kind="node" data-meta-pg-id="a" data-meta-rack="${racks.a}"><rect/></g>` +
    `<g data-cell-id="pg-node~b" data-meta-pg-kind="node" data-meta-pg-id="b" data-meta-rack="${racks.b}"><rect/></g>` +
    `<g data-cell-id="pg-link~a->b" data-meta-pg-kind="link" data-meta-pg-id="a->b" data-meta-pg-from="a" ` +
    `data-meta-pg-to="b"><path d="M0 0 L9 0" fill="none" pointer-events="stroke"/></g></svg>`;
  const root = host.querySelector('svg')!;
  return { root, index: buildCellIndex(root), pending: false };
}
const PENDING: Stage = { index: new Map(), pending: true };
const EMPTY: Stage = { index: new Map(), pending: false };

const RACK = ['rack'];
const ROLE = ['role'];
interface Props {
  stage: Stage;
  entries: readonly string[];
  patches: PatchMap;
}
const LEGEND: string[] = [];
const PROBLEMS: never[] = [];

/** The renders of the hook, for the test that a store write paints with no render. */
let renders = 0;
const LEGEND_SHOWN = ['pg-node~a', 'pg-node~b'];

function setup(stage: Stage, reactStrictMode = false, legend = false) {
  return renderHook(
    ({ stage, entries, patches }: Props) => {
      renders += 1;
      return useHighlight(stage, {
        legendMembers: legend ? LEGEND_SHOWN : LEGEND,
        legendShown: legend,
        patches,
        problems: PROBLEMS,
        entries,
        xml: undefined,
      });
    },
    { initialProps: { stage, entries: RACK, patches: new Map() }, reactStrictMode }
  );
}
const hits = (stage: Stage) =>
  [...stage.root!.querySelectorAll('.dmap-legend-hit')].map((el) => el.getAttribute('data-cell-id')).sort();
const keyOf = (rack: string) => JSON.stringify([rack]);

describe('useHighlight: the highlight selection', () => {
  it('gives the groups of the stage, and none while the stage builds or with no entries', () => {
    const stage = stageOf({ a: 'r1', b: 'r2' });
    const { result, rerender } = setup(stage);
    expect(result.current.groups.map((g) => g.values.map((v) => v.label))).toEqual([['r1', 'r2']]);
    rerender({ stage: PENDING, entries: RACK, patches: new Map() });
    expect(result.current.groups).toEqual([]);
    rerender({ stage, entries: [], patches: new Map() });
    expect(result.current.groups).toEqual([]);
  });

  it('a change of the selection paints with no render: select A, then B', async () => {
    const stage = stageOf({ a: 'r1', b: 'r2' });
    const { result } = setup(stage);
    const store = result.current.store;
    const before = renders;
    act(() => store.setSelection({ entry: 'rack', key: keyOf('r1') }));
    await waitFor(() => expect(hits(stage)).toEqual(['pg-link~a->b', 'pg-node~a']));
    act(() => store.setSelection({ entry: 'rack', key: keyOf('r2') }));
    await waitFor(() => expect(hits(stage)).toEqual(['pg-link~a->b', 'pg-node~b']));
    act(() => store.setSelection(null));
    await waitFor(() => expect(stage.root!.classList.contains('dmap-legend-active')).toBe(false));
    expect(renders).toBe(before);
  });

  it('keeps the selection through new data, and a legend entry takes over and gives it back', async () => {
    const stage = stageOf({ a: 'r1', b: 'r2' });
    const { result, rerender } = setup(stage, false, true);
    const store = result.current.store;
    act(() => store.setSelection({ entry: 'rack', key: keyOf('r1') }));
    // new data: the same stage and entries, new patches
    rerender({ stage, entries: RACK, patches: new Map() });
    expect(store.get().selection).not.toBeNull();
    await waitFor(() => expect(hits(stage)).toEqual(['pg-link~a->b', 'pg-node~a']));
    // an entry of the panel legend under the pointer: its cells are the hits
    act(() => store.setLegend(['pg-node~b']));
    await waitFor(() => expect(hits(stage)).toEqual(['pg-node~b']));
    act(() => store.setLegend(null));
    await waitFor(() => expect(hits(stage)).toEqual(['pg-link~a->b', 'pg-node~a']));
    expect(store.get().selection).not.toBeNull();
  });

  it('keeps the selection through a pending stage (a diagram load, the time between two stages), and it shows again on the same diagram', async () => {
    const between = PENDING;
    const stage = stageOf({ a: 'r1', b: 'r2' });
    const { result, rerender } = setup(stage);
    const store = result.current.store;
    const selection = { entry: 'rack', key: keyOf('r1') };
    act(() => store.setSelection(selection));
    rerender({ stage: between, entries: RACK, patches: new Map() });
    expect(store.get().selection).toBe(selection);
    const again = stageOf({ a: 'r1', b: 'r2' });
    rerender({ stage: again, entries: RACK, patches: new Map() });
    expect(store.get().selection).toBe(selection);
    await waitFor(() => expect(hits(again)).toEqual(['pg-link~a->b', 'pg-node~a']));
  });

  it('keeps the selection in StrictMode, where each effect runs twice', async () => {
    const stage = stageOf({ a: 'r1', b: 'r2' });
    const { result, rerender } = setup(stage, true);
    const store = result.current.store;
    const selection = { entry: 'rack', key: keyOf('r2') };
    act(() => store.setSelection(selection));
    rerender({ stage, entries: RACK, patches: new Map() });
    expect(result.current.store.get().selection).toBe(selection);
    await waitFor(() => expect(hits(stage)).toEqual(['pg-link~a->b', 'pg-node~b']));
  });

  it('drops the selection when the complete stage does not have the value: a diagram edit, an empty stage', () => {
    const { result, rerender } = setup(stageOf({ a: 'r1', b: 'r2' }));
    const store = result.current.store;
    act(() => store.setSelection({ entry: 'rack', key: keyOf('r1') }));
    rerender({ stage: stageOf({ a: 'r3', b: 'r2' }), entries: RACK, patches: new Map() });
    expect(store.get().selection).toBeNull();
    act(() => store.setSelection({ entry: 'rack', key: keyOf('r2') }));
    rerender({ stage: EMPTY, entries: RACK, patches: new Map() });
    expect(store.get().selection).toBeNull();
  });

  it('drops the selection at once when its entry leaves the option, also while the stage builds', () => {
    const { result, rerender } = setup(stageOf({ a: 'r1', b: 'r2' }));
    const store = result.current.store;
    act(() => store.setSelection({ entry: 'rack', key: keyOf('r1') }));
    rerender({ stage: PENDING, entries: ROLE, patches: new Map() });
    expect(store.get().selection).toBeNull();
  });

  it('reads an entry of the option in its canonical form', () => {
    const stage = stageOf({ a: 'r1', b: 'r2' });
    const { result, rerender } = setup(stage);
    const store = result.current.store;
    const selection = { entry: 'rack', key: keyOf('r1') };
    act(() => store.setSelection(selection));
    rerender({ stage, entries: [' Rack '], patches: new Map() });
    expect(store.get().selection).toBe(selection);
  });

  it('drops a selection that names a value the stage does not have', () => {
    const { result } = setup(stageOf({ a: 'r1', b: 'r2' }));
    const store = result.current.store;
    act(() => store.setSelection({ entry: 'rack', key: keyOf('nope') }));
    expect(store.get().selection).toBeNull();
  });
});
