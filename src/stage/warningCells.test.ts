import { describe, expect, it } from 'vitest';
import type { ReportEntry } from '../binding/report';
import type { Use } from '../binding/uses';
import type { CellIndex } from '../types';
import type { QueryFailure } from './queryFailures';
import type { ReportGroup } from './reportView';
import { cellsOfRefIds, failureCells, groupCells, inIndex, panelWarning } from './warningCells';

const bindsTo = (refId: string, kind: Use['kind'] = 'status'): Use =>
  ({ kind, refId, match: {}, path: `x.${refId}` }) as Use;
/** cell id -> its uses: a and b read `up`, l reads `tx` and `rx`, c reads nothing */
const uses = new Map<string, Use[]>([
  ['a', [bindsTo('up')]],
  ['b', [bindsTo('up'), bindsTo('cpu', 'row')]],
  ['l', [bindsTo('tx', 'up'), bindsTo('rx', 'down')]],
  ['c', []],
]);
const group = (...entries: ReportEntry[]): ReportGroup => ({ entries, uses: [] });

describe('the cells of a warning', () => {
  it('a report group: the union of the cells of its entries', () => {
    expect(
      groupCells(
        group(
          { kind: 'missing-attr', cls: 'n', path: 'classes.n.status', attr: 'job', cellIds: ['a', 'b'] },
          { kind: 'missing-attr', cls: 'n', path: 'classes.n.url', attr: 'job', cellIds: ['b', 'c'] }
        ),
        uses
      )
    ).toEqual(['a', 'b', 'c']);
  });

  it('an unknown query: the cells that bind its refId', () => {
    expect(groupCells(group({ kind: 'unknown-ref', cls: 'n', path: 'classes.n.status', refId: 'up' }), uses)).toEqual([
      'a',
      'b',
    ]);
    expect(groupCells(group({ kind: 'unknown-ref', cls: 'n', path: 'x', refId: 'nothing' }), uses)).toEqual([]);
  });

  it('a failed query: every cell that binds one of its queries (status, rows, link halves)', () => {
    const failure: QueryFailure = {
      datasource: 'VM',
      datasourceKind: 'name',
      causeKind: 'dns',
      details: '',
      queries: [{ refId: 'cpu' }, { refId: 'rx' }],
    };
    expect(failureCells(failure, uses)).toEqual(['b', 'l']);
    expect(cellsOfRefIds(uses, new Set(['tx']))).toEqual(['l']);
  });

  it('a panel-level warning has no cells', () => {
    for (const entry of [
      { kind: 'schema', path: 'classes.n', message: 'bad' },
      { kind: 'yaml', line: 3, message: 'bad' },
      { kind: 'outdated-config', version: 3 },
      { kind: 'class-cycle', cls: 'n' },
      { kind: 'class-no-cells', cls: 'n' },
      { kind: 'orphan-series', refId: 'up', labels: [], more: 0 },
      { kind: 'invalid-series', refId: 'up', message: 'bad' },
    ] as ReportEntry[]) {
      expect(groupCells(group(entry), uses), entry.kind).toEqual([]);
    }
    expect(panelWarning('The panel ignores 1 rule', 'legacy-rules')).toEqual({
      key: JSON.stringify(['panel', 'legacy-rules']),
      text: 'The panel ignores 1 rule',
      cells: [],
    });
  });

  it('keeps only the cells of the diagram, each one time', () => {
    const index = new Map([
      ['a', {}],
      ['b', {}],
    ]) as unknown as CellIndex;
    expect(inIndex(['b', 'gone', 'a', 'b'], index)).toEqual(['b', 'a']);
    expect(inIndex(['gone'], index)).toEqual([]);
  });
});
