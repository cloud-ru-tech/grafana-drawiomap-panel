import { describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { CellIndex } from '../types';
import type { UseProblemsInput } from './useProblems';

// Counts the loads of the setup chunk; `fail` makes a load reject as a chunk that did not load.
const { chunk, setupChunk } = vi.hoisted(() => {
  const chunk = { loads: 0, fail: false };
  const setupChunk = async (importOriginal: () => Promise<unknown>) => {
    chunk.loads++;
    if (chunk.fail) {
      throw new Error('Loading chunk setup-problems failed');
    }
    return importOriginal();
  };
  return { chunk, setupChunk };
});
vi.mock('../problems/setupProblems', setupChunk);

const input = (editing: boolean): UseProblemsInput => ({
  bound: {
    report: [{ kind: 'class-no-cells', cls: 'spare' }],
    cells: new Map([
      [
        'a',
        {
          patch: { cellId: 'a', urls: [], status: { state: 'down', kind: 'down', text: 'Down', refId: 'A' } },
          uses: [],
        },
      ],
    ]),
  },
  config: null,
  index: new Map([['a', {}]]) as unknown as CellIndex,
  data: {} as UseProblemsInput['data'],
  replaceVariables: (text) => text,
  datasourceName: () => undefined,
  editing,
  showData: true,
});

const summaries = (problems: ReadonlyArray<{ summary: string }>) => problems.map((p) => p.summary);
const DATA = '1 cell is down: query A';
const SETUP = 'No cell uses class "spare"';

describe('useProblems', () => {
  it('builds the data problems in view mode and loads no setup chunk', async () => {
    const { useProblems } = await import('./useProblems');
    const { result } = renderHook(() => useProblems(input(false)));
    expect(summaries(result.current)).toEqual([DATA]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(chunk.loads).toBe(0);
  });

  it('adds the setup problems in panel edit when the chunk is there, and later edits build them at once', async () => {
    const { useProblems } = await import('./useProblems');
    const first = renderHook(() => useProblems(input(true)));
    expect(summaries(first.result.current)).toEqual([DATA]);
    await waitFor(() => expect(summaries(first.result.current)).toEqual([SETUP, DATA]));
    // a new panel edit: the chunk is cached, the first render has every problem
    const second = renderHook(() => useProblems(input(true)));
    expect(summaries(second.result.current)).toEqual([SETUP, DATA]);
    expect(chunk.loads).toBe(1);
  });

  it('keeps the data problems when the chunk does not load, and tries again at the next panel edit', async () => {
    vi.resetModules();
    chunk.loads = 0;
    chunk.fail = true;
    // a fresh factory: the mock of the first tests keeps its loaded module
    vi.doMock('../problems/setupProblems', setupChunk);
    const { useProblems } = await import('./useProblems');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failed = renderHook(() => useProblems(input(true)));
    await waitFor(() => expect(chunk.loads).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(summaries(failed.result.current)).toEqual([DATA]);
    // the failure is not silent: one warning with the error of the load (the test runner wraps the error of a mock)
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Failed to load setup problems chunk', expect.any(Error));
    warn.mockRestore();
    failed.unmount();

    chunk.fail = false;
    const retried = renderHook(() => useProblems(input(true)));
    await waitFor(() => expect(summaries(retried.result.current)).toEqual([SETUP, DATA]));
    expect(chunk.loads).toBe(2);
  });
});
