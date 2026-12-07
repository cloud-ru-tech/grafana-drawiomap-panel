import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ReportEntry } from '../binding/report';
import type { Status } from '../binding/status';
import type { CellPatch } from '../types';
import { CATALOGUE, describeEntry, REPORT_KINDS, type ReportKind } from './catalogue';
import { formatQueryFailure, STATUS_META } from './dataProblems';
import type { FailureCauseKind, QueryFailure, QueryInfo } from './queryFailures';
import { buildProblems } from './setupProblems';
import type { BuildProblemsInput, ProblemItem } from './types';

const summaryOf = (entry: ReportEntry) => describeEntry(entry).summary;

describe('the catalogue', () => {
  it('has one row for each report kind', () => {
    expect(Object.keys(CATALOGUE).sort()).toEqual([...REPORT_KINDS].sort());
  });

  it('keeps the information of the Match report and the YAML-only kinds out of the problem list', () => {
    const notProblems = REPORT_KINDS.filter((kind) => CATALOGUE[kind].audience !== 'problem');
    expect(notProblems.sort()).toEqual(['orphan-series', 'query-unavailable', 'unmeasured-link', 'yaml']);
    expect(REPORT_KINDS.filter((kind) => CATALOGUE[kind].severity === 'info')).toEqual(['unmeasured-link']);
  });

  it('orders the report groups by the priority of the kind', () => {
    const priority = (kind: ReportKind) => CATALOGUE[kind].sortPriority ?? 4;
    expect(
      (['missing-attr', 'unknown-ref', 'matcher-error', 'no-series', 'schema', 'unmeasured-link'] as const).map(
        priority
      )
    ).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('the short line of each kind', () => {
  const samples: Record<ReportEntry['kind'], ReportEntry> = {
    'unmeasured-link': { kind: 'unmeasured-link', cls: 'link', attrs: ['key', 'port'], cellIds: ['l'] },
    'end-ambiguous': { kind: 'end-ambiguous', cls: 'link', cellIds: ['l'] },
    schema: { kind: 'schema', path: 'classes.host', message: 'Unknown key' },
    yaml: { kind: 'yaml', line: 3, message: 'Bad indent' },
    'class-no-match': { kind: 'class-no-match', cls: 'base', cellIds: ['node-rtr-a'] },
    'class-cycle': { kind: 'class-cycle', cls: 'host' },
    'class-unknown-parent': { kind: 'class-unknown-parent', cls: 'host' },
    'class-invalid-parent': { kind: 'class-invalid-parent', cls: 'host' },
    'unknown-ref': { kind: 'unknown-ref', cls: 'host', path: 'classes.host.status', refId: 'up' },
    'unknown-class': { kind: 'unknown-class', cellIds: ['node-rtr-a'], bind: 'nope' },
    'unknown-override': { kind: 'unknown-override', cellId: 'node-rtr-a' },
    'missing-attr': {
      kind: 'missing-attr',
      cls: 'host',
      path: 'classes.host.match',
      attr: 'job',
      cellIds: ['node-rtr-a'],
    },
    'matcher-error': {
      kind: 'matcher-error',
      cls: 'host',
      path: 'classes.host.match',
      text: '/(/',
      message: 'Bad pattern',
      cellIds: ['node-rtr-a'],
    },
    'template-unresolved': {
      kind: 'template-unresolved',
      cls: 'host',
      path: 'classes.host.url',
      cellIds: ['node-rtr-a'],
    },
    'query-unavailable': { kind: 'query-unavailable', refId: 'up', state: 'error', message: 'Timeout' },
    'no-series': { kind: 'no-series', cls: 'host', use: 'status', cellIds: ['node-rtr-a'] },
    'many-series': { kind: 'many-series', cls: 'host', use: 'status', cells: [{ id: 'node-rtr-a', count: 2 }] },
    'orphan-series': { kind: 'orphan-series', refId: 'up', labels: [{ job: 'wan1' }], more: 0 },
    'many-fields': { kind: 'many-fields', refId: 'up', message: 'Two value fields' },
    'invalid-series': { kind: 'invalid-series', refId: 'up', message: 'No time field' },
    'duplicate-series': { kind: 'duplicate-series', refId: 'up', labels: { job: 'wan1' } },
    'unit-mismatch': {
      kind: 'unit-mismatch',
      cls: 'link',
      use: 'status',
      units: ['bps', 's'],
      cellIds: ['node-rtr-a'],
    },
    'capacity-fallback': { kind: 'capacity-fallback', cls: 'link', reason: 'No unit', cellIds: ['node-rtr-a'] },
    'bad-cap': { kind: 'bad-cap', attr: 'cap', value: 'fast', cellIds: ['node-rtr-a'] },
    'cap-conflict': { kind: 'cap-conflict', cap: '1G', capacity: '2G', cellIds: ['node-rtr-a'] },
    'no-edge-ends': { kind: 'no-edge-ends', reason: 'compressed page', cellIds: ['node-rtr-a'] },
    'unused-field': { kind: 'unused-field', cls: 'host', field: 'up', cellIds: ['node-rtr-a'] },
    'class-no-cells': { kind: 'class-no-cells', cls: 'host' },
  };

  it.each(REPORT_KINDS)('gives one non-empty line for the kind %s', (kind) => {
    const line = summaryOf(samples[kind]);
    expect(line.trim()).not.toBe('');
    expect(line).not.toContain('\n');
  });

  it('names the attribute that does not parse in bad-cap', () => {
    expect(summaryOf({ kind: 'bad-cap', attr: 'capacity', value: 'abc', cellIds: ['l'] })).toBe(
      'Link speed capacity="abc" is not valid (1 cell)'
    );
    expect(summaryOf({ kind: 'bad-cap', attr: 'cap', value: 'abc', cellIds: ['l'] })).toBe(
      'Link speed cap="abc" is not valid (1 cell)'
    );
  });

  it('words cap-conflict with singular/plural count', () => {
    expect(summaryOf({ kind: 'cap-conflict', cap: '1G', capacity: '2G', cellIds: ['l'] })).toBe(
      '1 cell has two different link speeds'
    );
  });

  it('has a sample for each report kind', () => {
    expect(Object.keys(samples).sort()).toEqual([...REPORT_KINDS].sort());
  });
});

/**
 * The docs page lists the short line of each problem in its tables. Each placeholder (`{n}`, `{cls}`, `{refId}`, …)
 * and each number reads as one slot, so a renamed placeholder still matches, and a new kind fails until the page has
 * its line.
 */
describe('docs/guide/problems.md', () => {
  const page = readFileSync(resolve(__dirname, '..', '..', 'docs', 'guide', 'problems.md'), 'utf8');
  // A value in a sample entry starts with `qq`: it reads as one slot, as a placeholder of the page does.
  const slots = (line: string) =>
    line
      .replace(/\{q\}/g, 'query {refId} ({datasource})')
      .replace(/\{[^}]+\}|qq\w+|\d+/g, '{}')
      .trim();
  // the first column of each table row, when it is one code span: the short line
  const documented = new Set(
    page
      .split('\n')
      .flatMap((line) => /^\|(?:[^|]*\|)?\s*`([^`]+)`\s*\|/.exec(line)?.slice(1) ?? [])
      .map(slots)
  );
  const info = (): QueryInfo => ({ datasource: 'qqds', datasourceKind: 'name' });
  const two = ['a', 'b'];

  const samples: { [K in ReportKind]: ReportEntry & { kind: K } } = {
    schema: { kind: 'schema', path: 'classes.qqcls.qqfield', message: 'qqmessage' },
    yaml: { kind: 'yaml', line: 3, message: 'qqmessage' },
    'class-no-match': { kind: 'class-no-match', cls: 'qqcls', cellIds: two },
    'class-cycle': { kind: 'class-cycle', cls: 'qqcls' },
    'class-unknown-parent': { kind: 'class-unknown-parent', cls: 'qqcls' },
    'class-invalid-parent': { kind: 'class-invalid-parent', cls: 'qqcls' },
    'unknown-ref': { kind: 'unknown-ref', cls: 'qqcls', path: 'classes.qqcls.status', refId: 'qqref' },
    'unknown-class': { kind: 'unknown-class', cellIds: two, bind: 'qqbind' },
    'unknown-override': { kind: 'unknown-override', cellId: 'qqcell' },
    'missing-attr': { kind: 'missing-attr', cls: 'qqcls', path: 'classes.qqcls.status', attr: 'qqattr', cellIds: two },
    'matcher-error': {
      kind: 'matcher-error',
      cls: 'qqcls',
      path: 'classes.qqcls.match',
      text: 'qqtext',
      message: 'qqmessage',
      cellIds: two,
    },
    'template-unresolved': { kind: 'template-unresolved', cls: 'qqcls', path: 'classes.qqcls.url', cellIds: two },
    'query-unavailable': { kind: 'query-unavailable', refId: 'qqref', state: 'error', message: 'qqmessage' },
    'unmeasured-link': { kind: 'unmeasured-link', cls: 'qqcls', attrs: ['qqattr'], cellIds: two },
    'end-ambiguous': { kind: 'end-ambiguous', cls: 'qqcls', cellIds: two },
    'no-series': { kind: 'no-series', cls: 'qqcls', use: 'classes.qqcls.qquse', cellIds: two },
    'many-series': {
      kind: 'many-series',
      cls: 'qqcls',
      use: 'classes.qqcls.qquse',
      cells: two.map((id) => ({ id, count: 2 })),
    },
    'orphan-series': { kind: 'orphan-series', refId: 'qqref', labels: [{ job: 'qqjob' }], more: 1 },
    'many-fields': { kind: 'many-fields', refId: 'qqref', message: 'qqmessage' },
    'invalid-series': { kind: 'invalid-series', refId: 'qqref', message: 'qqmessage' },
    'duplicate-series': { kind: 'duplicate-series', refId: 'qqref', labels: { job: 'qqjob' } },
    'unit-mismatch': {
      kind: 'unit-mismatch',
      cls: 'qqcls',
      use: 'classes.qqcls.qquse',
      units: ['qqunit'],
      cellIds: two,
    },
    'capacity-fallback': { kind: 'capacity-fallback', cls: 'qqcls', reason: 'qqreason', cellIds: two },
    'bad-cap': { kind: 'bad-cap', attr: 'qqattr' as 'cap', value: 'qqvalue', cellIds: two },
    'cap-conflict': { kind: 'cap-conflict', cap: 'qqcap', capacity: 'qqcapacity', cellIds: two },
    'no-edge-ends': { kind: 'no-edge-ends', reason: 'qqreason', cellIds: two },
    'unused-field': { kind: 'unused-field', cls: 'qqcls', field: 'qqfield', cellIds: two },
    'class-no-cells': { kind: 'class-no-cells', cls: 'qqcls' },
  };
  // A query with no result yet is never a problem: the page says so in prose, with no short line.
  const undocumented: readonly ReportKind[] = ['query-unavailable'];

  it.each(REPORT_KINDS.filter((kind) => !undocumented.includes(kind)))('lists the short line of %s', (kind) => {
    const entry = samples[kind];
    // the problem list has the datasource names; the Match report and the YAML markers do not
    const ctx = CATALOGUE[kind].audience === 'problem' ? { queryInfo: info } : {};
    expect(documented).toContain(slots(describeEntry(entry, ctx).summary));
  });

  const problemsOf = (over: Partial<BuildProblemsInput>): ProblemItem[] =>
    buildProblems({
      bound: { report: [], cells: new Map() },
      config: null,
      index: new Map(two.map((id) => [id, {}])) as unknown as BuildProblemsInput['index'],
      data: {} as BuildProblemsInput['data'],
      queryInfo: info,
      editing: true,
      showData: true,
      ...over,
    });

  it.each(Object.keys(STATUS_META))('lists the short line of the cell status %s', (kind) => {
    const patch = (cellId: string): CellPatch => ({
      cellId,
      urls: [],
      status: { state: 'critical', text: '–', refId: 'qqref', kind: kind as Status['kind'] },
    });
    const cells = new Map(two.map((id) => [id, { patch: patch(id), uses: [] }]));
    const [problem] = problemsOf({ bound: { report: [], cells } });
    expect(documented).toContain(slots(problem.summary));
  });

  const causes: Record<FailureCauseKind, Partial<QueryFailure>> = {
    syntax: {},
    expensive: {},
    dns: {},
    refused: {},
    'no-route': {},
    timeout: {},
    'not-found': {},
    unauthorized: {},
    forbidden: {},
    'server-error': { status: 502 },
    other: {},
  };
  it.each(Object.entries(causes))('lists the short line of the failed query cause %s', (causeKind, over) => {
    const failure: QueryFailure = {
      datasource: 'qqds',
      datasourceKind: 'name',
      causeKind: causeKind as FailureCauseKind,
      details: 'qqmessage',
      queries: [{ refId: 'qqref' }],
      ...over,
    };
    expect(documented).toContain(slots(formatQueryFailure(failure, two).summary));
  });

  it('lists the short line of a request-wide failure and of a failed query that no cell uses', () => {
    const wide: QueryFailure = {
      datasource: 'qqds',
      datasourceKind: 'request-wide',
      causeKind: 'other',
      details: 'qqmessage',
      queries: [{ refId: 'qqref' }],
    };
    expect(documented).toContain(slots(formatQueryFailure(wide, two).summary));
    const [unused] = problemsOf({
      data: { errors: [{ refId: 'qqref', message: 'qqmessage' }], request: { targets: [{ refId: 'qqref' }] } } as never,
    });
    expect(unused.key).toBe(JSON.stringify(['failure-unused', 'qqref']));
    expect(documented).toContain(slots(unused.summary));
  });
});
