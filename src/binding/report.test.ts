import type { Labels } from '@grafana/data';
import { describe, expect, expectTypeOf, it } from 'vitest';

import type { MatchBlock } from '../model/v4';
import { Report, REPORT_KINDS, type ReportEntry, type UsePath } from './report';

describe('S4 report contract', () => {
  it('lists each report kind in S4 order', () => {
    expect(REPORT_KINDS).toEqual([
      'schema',
      'yaml',
      'class-no-match',
      'class-cycle',
      'class-unknown-parent',
      'class-invalid-parent',
      'unknown-ref',
      'unknown-class',
      'unknown-override',
      'missing-attr',
      'matcher-error',
      'template-unresolved',
      'query-unavailable',
      'unmeasured-link',
      'end-ambiguous',
      'no-series',
      'many-series',
      'orphan-series',
      'many-fields',
      'invalid-series',
      'duplicate-series',
      'unit-mismatch',
      'capacity-fallback',
      'bad-cap',
      'cap-conflict',
      'no-edge-ends',
      'unused-field',
      'class-no-cells',
    ]);
  });

  it('keeps the exact fields of each S4 row', () => {
    expectTypeOf<Extract<ReportEntry, { kind: 'schema' }>>().toEqualTypeOf<{
      kind: 'schema';
      path: string;
      message: string;
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'yaml' }>>().toEqualTypeOf<{
      kind: 'yaml';
      line: number;
      message: string;
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'class-no-match' }>>().toEqualTypeOf<{
      kind: 'class-no-match';
      cls: string;
      cellIds: string[];
    }>();
    expectTypeOf<
      Extract<ReportEntry, { kind: 'class-cycle' | 'class-unknown-parent' | 'class-invalid-parent' }>
    >().toEqualTypeOf<{ kind: 'class-cycle' | 'class-unknown-parent' | 'class-invalid-parent'; cls: string }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'unknown-ref' }>>().toEqualTypeOf<{
      kind: 'unknown-ref';
      cls: string;
      path: string;
      refId: string;
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'unknown-class' }>>().toEqualTypeOf<{
      kind: 'unknown-class';
      cellIds: string[];
      bind: string;
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'unknown-override' }>>().toEqualTypeOf<{
      kind: 'unknown-override';
      cellId: string;
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'missing-attr' }>>().toEqualTypeOf<{
      kind: 'missing-attr';
      cls: string;
      path: string;
      attr: string;
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'matcher-error' }>>().toEqualTypeOf<{
      kind: 'matcher-error';
      cls: string;
      path: string;
      text: string;
      message: string;
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'template-unresolved' }>>().toEqualTypeOf<{
      kind: 'template-unresolved';
      cls: string;
      path: string;
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'query-unavailable' }>>().toEqualTypeOf<{
      kind: 'query-unavailable';
      refId: string;
      state: 'error' | 'loading';
      message: string;
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'unmeasured-link' }>>().toEqualTypeOf<{
      kind: 'unmeasured-link';
      cls: string;
      attrs: string[];
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'end-ambiguous' }>>().toEqualTypeOf<{
      kind: 'end-ambiguous';
      cls: string;
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'no-series' }>>().toEqualTypeOf<{
      kind: 'no-series';
      cls: string;
      use: UsePath;
      refId?: string;
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'many-series' }>>().toEqualTypeOf<{
      kind: 'many-series';
      cls: string;
      use: UsePath;
      refId?: string;
      cells: Array<{ id: string; count: number }>;
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'orphan-series' }>>().toEqualTypeOf<{
      kind: 'orphan-series';
      refId: string;
      labels: Labels[];
      more: number;
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'many-fields' | 'invalid-series' }>>().toEqualTypeOf<{
      kind: 'many-fields' | 'invalid-series';
      refId: string;
      message: string;
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'duplicate-series' }>>().toEqualTypeOf<{
      kind: 'duplicate-series';
      refId: string;
      labels: Labels;
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'unit-mismatch' }>>().toEqualTypeOf<{
      kind: 'unit-mismatch';
      cls: string;
      use: UsePath;
      units: string[];
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'capacity-fallback' }>>().toEqualTypeOf<{
      kind: 'capacity-fallback';
      cls: string;
      reason: string;
      refId?: string;
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'bad-cap' }>>().toEqualTypeOf<{
      kind: 'bad-cap';
      attr: 'cap' | 'capacity';
      value: string;
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'cap-conflict' }>>().toEqualTypeOf<{
      kind: 'cap-conflict';
      cap: string;
      capacity: string;
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'no-edge-ends' }>>().toEqualTypeOf<{
      kind: 'no-edge-ends';
      reason: string;
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'unused-field' }>>().toEqualTypeOf<{
      kind: 'unused-field';
      cls: string;
      field: string;
      cellIds: string[];
    }>();
    expectTypeOf<Extract<ReportEntry, { kind: 'class-no-cells' }>>().toEqualTypeOf<{
      kind: 'class-no-cells';
      cls: string;
    }>();
    expectTypeOf<ReportEntry['kind']>().toEqualTypeOf<(typeof REPORT_KINDS)[number]>();
    expectTypeOf<UsePath>().toEqualTypeOf<string>();
    expectTypeOf<typeof REPORT_KINDS>().toExtend<readonly string[]>();
  });

  it('accepts one matcher or a list per cell attribute', () => {
    expectTypeOf<MatchBlock>().toEqualTypeOf<Record<string, string | string[]>>();
  });
});

describe('the report collector of one bind', () => {
  it('keeps the entries of the validation first, as they are', () => {
    const schema: ReportEntry = { kind: 'schema', path: 'classes.a', message: 'bad' };
    const report = new Report([schema, schema]);
    report.once({ kind: 'class-no-cells', cls: 'a' });
    expect(report.entries).toEqual([schema, schema, { kind: 'class-no-cells', cls: 'a' }]);
  });

  it('does not change the array that it starts from', () => {
    const first: ReportEntry[] = [{ kind: 'yaml', line: 1, message: 'bad' }];
    const report = new Report(first);
    report.once({ kind: 'class-no-cells', cls: 'a' });
    expect(first).toHaveLength(1);
  });

  it('adds an entry with no cells once, at its first place', () => {
    const report = new Report();
    report.once({ kind: 'unknown-ref', cls: 'a', path: 'classes.a.status', refId: 'A' });
    report.once({ kind: 'class-no-cells', cls: 'b' });
    report.once({ kind: 'unknown-ref', cls: 'a', path: 'classes.a.status', refId: 'A' });
    report.once({ kind: 'unknown-ref', cls: 'a', path: 'classes.a.text', refId: 'A' });
    expect(report.entries).toEqual([
      { kind: 'unknown-ref', cls: 'a', path: 'classes.a.status', refId: 'A' },
      { kind: 'class-no-cells', cls: 'b' },
      { kind: 'unknown-ref', cls: 'a', path: 'classes.a.text', refId: 'A' },
    ]);
  });

  it('merges the cells of the same entry in the order of the cells, each cell once', () => {
    const report = new Report();
    report.cell({ kind: 'no-series', cls: 'a', use: 'classes.a.status', refId: 'A' }, 'c2');
    report.cell({ kind: 'missing-attr', cls: 'a', path: 'classes.a.status', attr: 'key' }, 'c3');
    report.cell({ kind: 'no-series', cls: 'a', use: 'classes.a.status', refId: 'A' }, 'c1');
    report.cell({ kind: 'no-series', cls: 'a', use: 'classes.a.status', refId: 'A' }, 'c2');
    expect(report.entries).toEqual([
      { kind: 'no-series', cls: 'a', use: 'classes.a.status', refId: 'A', cellIds: ['c2', 'c1'] },
      { kind: 'missing-attr', cls: 'a', path: 'classes.a.status', attr: 'key', cellIds: ['c3'] },
    ]);
  });

  it('keeps entries apart when one field differs', () => {
    const report = new Report();
    report.cell({ kind: 'missing-attr', cls: 'a', path: 'classes.a.status', attr: 'key' }, 'c1');
    report.cell({ kind: 'missing-attr', cls: 'a', path: 'classes.a.status', attr: 'port' }, 'c1');
    report.cell({ kind: 'missing-attr', cls: 'b', path: 'classes.a.status', attr: 'key' }, 'c1');
    expect(report.entries.map((entry) => ('cellIds' in entry ? entry.cellIds : []))).toEqual([['c1'], ['c1'], ['c1']]);
  });

  it('merges the cells of an entry that another module made', () => {
    const report = new Report();
    report.cell({ kind: 'bad-cap', attr: 'cap', value: 'abc' }, 'l1');
    report.cells({ kind: 'bad-cap', attr: 'cap', value: 'abc', cellIds: ['l2', 'l1'] });
    report.cells({ kind: 'capacity-fallback', cls: 'lan', reason: 'no series', refId: 'speed', cellIds: ['l1'] });
    expect(report.entries).toEqual([
      { kind: 'bad-cap', attr: 'cap', value: 'abc', cellIds: ['l1', 'l2'] },
      { kind: 'capacity-fallback', cls: 'lan', reason: 'no series', refId: 'speed', cellIds: ['l1'] },
    ]);
  });

  it('gives one many-series entry for a class and a use, with the count of each cell', () => {
    const report = new Report();
    report.manySeries('a', 'classes.a.text', 'c1', 2, 'A');
    report.manySeries('a', 'classes.a.rows[0]', 'c1', 3);
    report.manySeries('a', 'classes.a.text', 'c2', 4, 'A');
    expect(report.entries).toEqual([
      {
        kind: 'many-series',
        cls: 'a',
        use: 'classes.a.text',
        refId: 'A',
        cells: [
          { id: 'c1', count: 2 },
          { id: 'c2', count: 4 },
        ],
      },
      { kind: 'many-series', cls: 'a', use: 'classes.a.rows[0]', cells: [{ id: 'c1', count: 3 }] },
    ]);
  });
});
