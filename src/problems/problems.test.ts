import {
  createTheme,
  dateTime,
  LoadingState,
  type DataQueryError,
  type PanelData,
  type TimeRange,
} from '@grafana/data';
import { describe, expect, it } from 'vitest';
import type { ReportEntry } from '../config/report';
import { statusOfUse } from '../binding/statusEval';
import type { Use } from '../binding/uses';
import type { BindingConfig } from '../config/v4';
import { panelQueries } from '../query/panelQueries';
import type { CellIndex, CellPatch, PatchMap } from '../types';
import type { Status } from '../binding/status';
import { buildProblems } from './setupProblems';
import {
  formatDuration,
  formatProblemParts,
  problemColor,
  worstSeverity,
  type BuildProblemsInput,
  type ProblemItem,
} from './types';
import type { QueryInfo } from './queryFailures';

const RANGE_TO = 1_000_000;
const defaultRange = (rawTo: TimeRange['raw']['to'] = 'now'): TimeRange => ({
  from: dateTime(0),
  to: dateTime(RANGE_TO),
  raw: { from: 'now-1h', to: rawTo },
});

const indexOf = (...ids: string[]): CellIndex =>
  new Map(ids.map((id) => [id, { meta: { id } }])) as unknown as CellIndex;

/** A patch with a status: `text` and `refId` have a default. */
const statusPatch = (cellId: string, status: Partial<Status> & Pick<Status, 'state'>): [string, CellPatch] => [
  cellId,
  { cellId, urls: [], status: { text: '–', refId: 'A', ...status } },
];

const useOf = (kind: Use['kind'], refId: string, path: string): Use => ({ kind, refId, path, match: {} }) as Use;

const defaultInfo = (map: Record<string, QueryInfo> = {}): ((refId: string) => QueryInfo) => {
  return (refId) =>
    map[refId] ?? {
      datasource: 'VictoriaMetrics',
      datasourceKind: 'name',
      expression: `metric_${refId}`,
    };
};

/** The inputs of a test: the patches and the uses of the cells, as two maps. `run` gives them as bound cells. */
type RunInput = Partial<Omit<BuildProblemsInput, 'bound'>> & {
  patches?: PatchMap;
  bound?: { report: ReportEntry[]; uses: Map<string, Use[]> };
};

/** The bound cells of the patches and the uses: the cells with a patch first, in their order. */
function cellsOf(patches: PatchMap, uses: Map<string, Use[]>): BuildProblemsInput['bound']['cells'] {
  return new Map(
    [...new Set([...patches.keys(), ...uses.keys()])].map((id) => [
      id,
      {
        patch: patches.get(id),
        uses: (uses.get(id) ?? []).map((use) => ({ use, snapshot: { state: 'empty' }, series: [] })),
      },
    ])
  );
}

function run(over: RunInput = {}): ProblemItem[] {
  const patches: PatchMap = over.patches ?? new Map();
  const ids = [...patches.keys()];
  return buildProblems({
    bound: { report: over.bound?.report ?? [], cells: cellsOf(patches, over.bound?.uses ?? new Map()) },
    config: over.config ?? null,
    index: over.index ?? indexOf(...ids),
    data: over.data ?? { timeRange: defaultRange() },
    queryInfo: over.queryInfo ?? defaultInfo(),
    editing: over.editing ?? false,
    showData: over.showData ?? true,
  });
}

describe('formatDuration', () => {
  it.each([
    [0, '0s'],
    [250, '250ms'],
    [45_000, '45s'],
    [90_000, '1m 30s'],
    [300_000, '5m'],
    [3_600_000, '1h'],
    [5_400_000, '1h 30m'],
    [86_400_000, '1d'],
    [93_600_000, '1d 2h'],
  ])('formats %d ms as %s', (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });
});

describe('worstSeverity and problemColor', () => {
  it('picks error over warning over stale and maps to theme tokens', () => {
    expect(worstSeverity([{ severity: 'stale' }])).toBe('stale');
    expect(worstSeverity([{ severity: 'stale' }, { severity: 'warning' }])).toBe('warning');
    expect(worstSeverity([{ severity: 'warning' }, { severity: 'error' }, { severity: 'stale' }])).toBe('error');

    const dark = createTheme({ colors: { mode: 'dark' } });
    const light = createTheme({ colors: { mode: 'light' } });
    for (const theme of [dark, light]) {
      expect(problemColor('error', theme, '#999')).toBe(theme.colors.error.text);
      expect(problemColor('warning', theme, '#999')).toBe(theme.colors.warning.text);
      expect(problemColor('stale', theme, '#999')).toBe('#999');
    }
  });
});

describe('cell status problems', () => {
  it('groups critical and warning cells by severity, kind, and query with up to 3 examples', () => {
    const patches: PatchMap = new Map([
      statusPatch('n1', { state: 'critical', kind: 'critical', refId: 'B', text: '98%' }),
      statusPatch('n2', { state: 'critical', kind: 'critical', refId: 'B', text: '95%' }),
      statusPatch('n3', { state: 'critical', kind: 'critical', refId: 'B', text: '92%' }),
      statusPatch('n4', { state: 'critical', kind: 'critical', refId: 'B', text: '90%' }),
      statusPatch('n5', { state: 'critical', kind: 'critical', refId: 'B', text: '88%' }),
      statusPatch('w1', { state: 'warning', kind: 'warning', refId: 'B', text: '75%' }),
      statusPatch('d1', { state: 'down', kind: 'down', refId: 'A', text: 'Down' }),
      statusPatch('ok', { state: 'normal', refId: 'A', text: 'Up' }),
    ]);
    const list = run({ patches });
    expect(list.map((p) => [p.severity, p.summary])).toEqual([
      ['error', '5 cells are critical: query B (VictoriaMetrics)'],
      ['error', '1 cell is down: query A (VictoriaMetrics)'],
      ['warning', '1 cell is at the warning level: query B (VictoriaMetrics)'],
    ]);
    expect(list[0].details).toBe(
      'The values are in the red range of the panel thresholds (for example 98%, 95%, 92%, and 2 more). Expression: metric_B. Examine the devices or links that the diagram shows in red.'
    );
    expect(list[1].details).toBe(
      'The value of query A (VictoriaMetrics) for these cells is "Down". Expression: metric_A. Examine the devices or links that the diagram shows as down.'
    );
    expect(list[2].details).toBe(
      'The values are in the orange or yellow range of the panel thresholds (for example 75%). Expression: metric_B. Examine the devices or links that the diagram shows in orange or yellow.'
    );
  });

  it('groups partial-no-value by query without splitting on coverage pairs', () => {
    const patches: PatchMap = new Map([
      statusPatch('n1', {
        state: 'missing',
        kind: 'partial-no-value',
        refId: 'A',
        reason: '1 of 3 series have no value',
        partial: { empty: 1, total: 3 },
      }),
      statusPatch('n2', {
        state: 'missing',
        kind: 'partial-no-value',
        refId: 'A',
        reason: '2 of 4 series have no value',
        partial: { empty: 2, total: 4 },
      }),
    ]);
    const [p] = run({ patches });
    expect(p.severity).toBe('warning');
    expect(p.summary).toBe('2 cells have incomplete data: query A (VictoriaMetrics)');
    expect(p.details).toContain('(for example 1 of 3 empty, 2 of 4 empty)');
    expect(p.cells).toEqual(['n1', 'n2']);
  });

  it('uses calm warning wording for no-data-nodata and error for no-data-down, adding author hint only in edit', () => {
    const patches: PatchMap = new Map([
      statusPatch('n1', { state: 'missing', kind: 'no-data-nodata', refId: 'A', reason: 'No data' }),
      statusPatch('n2', { state: 'down', kind: 'no-data-down', refId: 'B', reason: 'No data' }),
      statusPatch('n3', { state: 'missing', kind: 'no-value', refId: 'C', reason: 'No value' }),
    ]);
    const viewList = run({ patches, editing: false });
    expect(viewList.map((p) => [p.severity, p.summary])).toEqual([
      ['error', '1 cell is down (no data): query B (VictoriaMetrics)'],
      ['warning', '1 cell has no data: query A (VictoriaMetrics)'],
      ['warning', '1 cell has no value: query C (VictoriaMetrics)'],
    ]);
    expect(viewList[0].details).not.toContain('Compare the labels');
    expect(viewList[1].details).not.toContain('Compare the labels');

    const editList = run({ patches, editing: true });
    expect(editList[0].details).toContain('Compare the labels in `match` with the attributes of these cells.');
    expect(editList[1].details).toContain('Compare the labels in `match` with the attributes of these cells.');
  });

  it('computes stale sample age at render time for relative and absolute ranges, with fallback when time is absent', () => {
    const patchesRel: PatchMap = new Map([
      statusPatch('n1', {
        state: 'stale',
        kind: 'stale',
        refId: 'A',
        stale: { sampleAt: 700_000, freshnessMs: 120_000, relativeRange: true },
      }),
      statusPatch('n2', {
        state: 'stale',
        kind: 'stale',
        refId: 'A',
        stale: { sampleAt: 640_000, freshnessMs: 120_000, relativeRange: true },
      }),
    ]);
    const [rel] = run({ patches: patchesRel });
    expect(rel.severity).toBe('stale');
    expect(rel.summary).toBe('2 cells show old data: query A (VictoriaMetrics)');
    // Uses the oldest sample time (640_000); at now = 1_000_000, age = 360_000 = 6m
    expect(
      formatProblemParts(rel, 1_000_000)
        .map((part) => part.text)
        .join('')
    ).toBe(
      'The last value is 6m old. The limit is 2m. Expression: metric_A. Make sure that the datasource still receives new data for these cells.'
    );
    // At a later render time (1_030_000), age advances to 6m 30s
    expect(
      formatProblemParts(rel, 1_030_000)
        .map((part) => part.text)
        .join('')
    ).toContain('The last value is 6m 30s old. The limit is 2m.');

    const patchesAbs: PatchMap = new Map([
      statusPatch('n1', {
        state: 'stale',
        kind: 'stale',
        refId: 'A',
        stale: { sampleAt: 700_000, freshnessMs: 120_000, relativeRange: false },
      }),
    ]);
    const [abs] = run({ patches: patchesAbs, data: { timeRange: defaultRange(dateTime(RANGE_TO)) } });
    expect(
      formatProblemParts(abs, 9_999_999)
        .map((part) => part.text)
        .join('')
    ).toBe(
      'The last value is 5m before the end of the time range. The limit is 2m. Expression: metric_A. Make sure that the datasource still receives new data for these cells.'
    );

    const patchesFallback: PatchMap = new Map([statusPatch('n1', { state: 'stale', kind: 'stale', refId: 'A' })]);
    const [fb] = run({ patches: patchesFallback });
    expect(
      formatProblemParts(fb)
        .map((part) => part.text)
        .join('')
    ).toBe(
      'The last value is older than the freshness limit. Expression: metric_A. Make sure that the datasource still receives new data for these cells.'
    );
  });

  it('never shows loading states or setup-blocked statuses to viewers', () => {
    const patches: PatchMap = new Map([
      statusPatch('l1', { state: 'missing', kind: 'loading', refId: 'A', reason: 'Loading data' }),
      statusPatch('s1', { state: 'missing', kind: 'invalid-binding', refId: '' }),
      statusPatch('s2', { state: 'missing', kind: 'unknown-class', refId: '' }),
      statusPatch('s3', { state: 'missing', kind: 'class-no-match', refId: '' }),
      statusPatch('s4', { state: 'missing', kind: 'unknown-query', refId: 'Z' }),
      statusPatch('s5', { state: 'missing', kind: 'missing-attr', refId: 'A' }),
      statusPatch('s6', { state: 'missing', kind: 'matcher-error', refId: 'A' }),
      statusPatch('s7', { state: 'missing', kind: 'missing-timestamp', refId: 'A' }),
      statusPatch('s8', { state: 'missing', kind: 'query-failed', refId: 'A' }),
    ]);
    expect(
      run({
        patches,
        bound: {
          report: [{ kind: 'query-unavailable', refId: 'A', state: 'loading', message: 'Loading data' }],
          uses: new Map(),
        },
        editing: false,
      })
    ).toEqual([]);

    // Panel edit shows missing-timestamp (setup) only among those statuses
    const edit = run({ patches, editing: true });
    expect(edit).toHaveLength(1);
    expect(edit[0].summary).toBe('1 cell: the data has no time: query A (VictoriaMetrics)');
    expect(edit[0].severity).toBe('warning');
    expect(edit[0].group).toBe('setup');
  });

  it('omits datasource brackets and expression when absent', () => {
    const patches: PatchMap = new Map([statusPatch('n1', { state: 'down', kind: 'down', refId: 'A', text: 'Down' })]);
    const [p] = run({
      patches,
      queryInfo: () => ({ datasource: 'The panel datasource', datasourceKind: 'panel', expression: undefined }),
    });
    expect(p.summary).toBe('1 cell is down: query A');
    expect(p.details).toBe(
      'The value of query A for these cells is "Down". Examine the devices or links that the diagram shows as down.'
    );
  });
});

describe('query failure problems and merging', () => {
  const uses = new Map<string, Use[]>([
    ['n1', [useOf('status', 'A', 'classes.r.status')]],
    ['n2', [useOf('status', 'A', 'classes.r.status'), useOf('row', 'B', 'classes.r.rows[0]')]],
  ]);
  const index = indexOf('n1', 'n2');

  it.each([
    [
      'bad_data: parse error at char 5',
      'VictoriaMetrics rejects query A: 2 cells have no data',
      'did not accept the text',
    ],
    [
      'query timed out in evaluation',
      'VictoriaMetrics stops query A: 2 cells have no data',
      'time limit or sample limit',
    ],
    [
      'dial tcp: lookup vm: no such host',
      'VictoriaMetrics is not reachable: 2 cells have no data',
      'cannot find the host of VictoriaMetrics',
    ],
    [
      'dial tcp: connection refused',
      'VictoriaMetrics is not reachable: 2 cells have no data',
      'refused the connection',
    ],
    [
      'dial tcp: no route to host',
      'VictoriaMetrics is not reachable: 2 cells have no data',
      'no network route to VictoriaMetrics',
    ],
    ['context deadline exceeded', 'VictoriaMetrics does not answer: 2 cells have no data', 'did not answer in time'],
    [
      'datasource not found',
      'Datasource of query A not found: 2 cells have no data',
      'saved datasource: VictoriaMetrics',
    ],
    [
      '401 Unauthorized',
      'VictoriaMetrics refuses access (401): 2 cells have no data',
      'did not accept the credentials',
    ],
    ['403 Forbidden', 'VictoriaMetrics refuses access (403): 2 cells have no data', 'no permission on VictoriaMetrics'],
    ['502 Bad Gateway', 'VictoriaMetrics server error (502): 2 cells have no data', 'returned a server error'],
    ['Bad Gateway', 'VictoriaMetrics server error: 2 cells have no data', 'returned a server error'],
    ['unexpected failure', 'VictoriaMetrics cannot run query A: 2 cells have no data', 'Explore'],
  ])('formats query failure cause: %s', (message, summary, detailPart) => {
    const [p] = run({
      bound: { report: [{ kind: 'query-unavailable', refId: 'A', state: 'error', message }], uses },
      index,
      data: { errors: [{ refId: 'A', message }], timeRange: defaultRange() },
    });
    expect(p.summary).toBe(summary);
    expect(p.details).toContain(detailPart);
    expect(p.details).toContain('query A: metric_A');
    expect(p.severity).toBe('error');
    expect(p.group).toBe('data');
    expect(p.scope).toBe('panel');
    expect(p.cells).toEqual(['n1', 'n2']);
  });

  it('uses request-wide wording across multiple datasources and hides unused query failures', () => {
    const wideError: DataQueryError = { message: 'connection refused' };
    const report: ReportEntry[] = [
      { kind: 'query-unavailable', refId: 'A', state: 'error', message: 'connection refused' },
      { kind: 'query-unavailable', refId: 'B', state: 'error', message: 'connection refused' },
    ];
    const info = defaultInfo({
      A: { datasource: 'VictoriaMetrics', datasourceKind: 'name', expression: 'up' },
      B: { datasource: 'Inventory DB', datasourceKind: 'name', expression: 'SELECT 1' },
      U: { datasource: 'VictoriaMetrics', datasourceKind: 'name', expression: 'unused_expr' },
    });
    const list = run({
      bound: { report, uses },
      index,
      queryInfo: info,
      data: {
        errors: [wideError],
        request: { targets: [{ refId: 'A' }, { refId: 'B' }, { refId: 'U' }] } as never,
        timeRange: defaultRange(),
      },
      editing: true,
    });
    expect(list).toHaveLength(1);
    expect(list[0].summary).toBe('The panel request failed: 2 cells have no data');
    expect(list[0].details).toContain('The request of the panel failed with one error that names no query.');
    expect(list[0].details).toContain('• query A: up');
    expect(list[0].details).toContain('• query B: SELECT 1');
  });

  it('shows query-failure:unused only in panel edit when no request-wide failure is active', () => {
    const data = {
      errors: [{ refId: 'broken', message: 'bad_data: parse error' }],
      request: { targets: [{ refId: 'broken' }] } as never,
      timeRange: defaultRange(),
    };
    expect(run({ data, editing: false })).toEqual([]);
    const edit = run({ data, editing: true });
    expect(edit).toHaveLength(1);
    expect(edit[0].summary).toBe('Query broken (VictoriaMetrics) fails and no cell uses it');
    expect(edit[0].severity).toBe('warning');
    expect(edit[0].group).toBe('setup');
    expect(edit[0].details).toContain('Expression: metric_broken.');
    expect(edit[0].details).toContain('Remove query broken from the panel');
  });

  it('uses fallback subjects for raw uid and panel datasource', () => {
    const report: ReportEntry[] = [
      { kind: 'query-unavailable', refId: 'A', state: 'error', message: 'connection refused' },
    ];
    const [raw] = run({
      bound: { report, uses },
      index,
      queryInfo: () => ({ datasource: 'uid-123', datasourceKind: 'raw' }),
      data: { errors: [{ refId: 'A', message: 'connection refused' }], timeRange: defaultRange() },
    });
    expect(raw.summary).toBe('The datasource of query A is not reachable: 2 cells have no data');
    expect(raw.details).not.toContain('uid-123');

    const [panelDs] = run({
      bound: { report, uses },
      index,
      queryInfo: () => ({ datasource: 'The panel datasource', datasourceKind: 'panel' }),
      data: { errors: [{ refId: 'A', message: 'connection refused' }], timeRange: defaultRange() },
    });
    expect(panelDs.summary).toBe('The panel datasource is not reachable: 2 cells have no data');
  });
});

describe('setup problems, deduplication, showData option, and ordering', () => {
  it('hides no-series for status when the same cells show status:no-data-*, keeping other uses', () => {
    const patches: PatchMap = new Map([
      statusPatch('n1', { state: 'missing', kind: 'no-data-nodata', refId: 'up', reason: 'No data' }),
    ]);
    const uses = new Map<string, Use[]>([
      ['n1', [useOf('status', 'up', 'classes.r.status'), useOf('text', 'cpu', 'classes.r.text')]],
    ]);
    const report: ReportEntry[] = [
      { kind: 'no-series', cls: 'r', use: 'classes.r.status', refId: 'up', cellIds: ['n1'] },
      { kind: 'no-series', cls: 'r', use: 'classes.r.text', refId: 'cpu', cellIds: ['n1'] },
    ];
    const list = run({ patches, bound: { report, uses }, editing: true });
    expect(list.map((p) => p.summary)).toEqual([
      '1 cell has no data: query up (VictoriaMetrics)',
      '1 cell gets no data: class "r", text',
    ]);
  });

  it('gives the right many-series action for reduce-capable uses vs link-only uses', () => {
    const uses = new Map<string, Use[]>([
      ['n1', [useOf('text', 'cpu', 'classes.r.text')]],
      ['e1', [useOf('up', 'tx', 'classes.l.up')]],
    ]);
    const report: ReportEntry[] = [
      { kind: 'many-series', cls: 'r', use: 'classes.r.text', refId: 'cpu', cells: [{ id: 'n1', count: 2 }] },
      { kind: 'many-series', cls: 'l', use: 'classes.l.up', refId: 'tx', cells: [{ id: 'e1', count: 3 }] },
    ];
    const list = run({ bound: { report, uses }, index: indexOf('n1', 'e1'), editing: true });
    expect(list[0].details).toContain('Add `reduce` (`sum`, `max`, or `mean`) to `classes.r.text`.');
    expect(list[1].details).toContain('Add a label to the `match` so that each link gets one series.');
  });

  it('wires missingAttrHint for __ attributes, reads parent for class-unknown-parent, and excludes non-icon kinds', () => {
    const config: BindingConfig = {
      version: 4,
      freshness: '3x',
      classes: { child: { extends: 'ghost' } },
      overrides: {},
    };
    const report: ReportEntry[] = [
      { kind: 'class-unknown-parent', cls: 'child' },
      { kind: 'missing-attr', cls: 'r', path: 'classes.r.url', attr: '__from', cellIds: ['n1'] },
      { kind: 'orphan-series', refId: 'A', labels: [{ host: 'x' }], more: 0 },
      { kind: 'unmeasured-link', cls: 'l', attrs: ['host'], cellIds: ['e1'] },
      { kind: 'yaml', line: 1, message: 'bad' },
    ];
    const list = run({ bound: { report, uses: new Map() }, config, index: indexOf('n1', 'e1'), editing: true });
    expect(list.map((p) => p.summary)).toEqual([
      'Class "child" extends an unknown class',
      '1 cell has no attribute "__from"',
    ]);
    expect(list[0].details).toContain('`classes.child.extends` names "ghost"');
    expect(list[1].details).toContain('write $__from instead of ${__from}');
  });

  it('hides data problems when showData is false while keeping setup problems in panel edit', () => {
    const patches: PatchMap = new Map([statusPatch('n1', { state: 'down', kind: 'down', refId: 'A', text: 'Down' })]);
    const report: ReportEntry[] = [{ kind: 'unknown-override', cellId: 'gone' }];
    // View mode + showData false -> empty
    expect(run({ patches, bound: { report, uses: new Map() }, editing: false, showData: false })).toEqual([]);
    // Panel edit + showData false -> setup problems still show, data problems hidden
    const editOff = run({ patches, bound: { report, uses: new Map() }, editing: true, showData: false });
    expect(editOff.map((p) => p.summary)).toEqual(['Override "gone": the diagram has no such cell']);
  });

  it('orders panel problems before cell problems, worst severity first, then most cells', () => {
    const patches: PatchMap = new Map([
      statusPatch('n1', { state: 'warning', kind: 'warning', refId: 'W', text: '70%' }),
      statusPatch('n2', { state: 'warning', kind: 'warning', refId: 'W', text: '72%' }),
      statusPatch('n3', { state: 'down', kind: 'down', refId: 'D1', text: 'Down' }),
      statusPatch('n4', { state: 'critical', kind: 'critical', refId: 'C2', text: '95%' }),
      statusPatch('n5', { state: 'critical', kind: 'critical', refId: 'C2', text: '99%' }),
      statusPatch('n6', { state: 'stale', kind: 'stale', refId: 'S' }),
    ]);
    const report: ReportEntry[] = [
      { kind: 'class-no-cells', cls: 'unused' },
      { kind: 'schema', path: 'version', message: 'Invalid literal value, expected 4' },
    ];
    const list = run({
      patches,
      bound: { report, uses: new Map() },
      editing: true,
    });
    expect(list.map((p) => [p.scope, p.severity, p.summary])).toEqual([
      ['panel', 'error', 'Config setting version is not valid'],
      ['panel', 'warning', 'No cell uses class "unused"'],
      ['cell', 'error', '2 cells are critical: query C2 (VictoriaMetrics)'],
      ['cell', 'error', '1 cell is down: query D1 (VictoriaMetrics)'],
      ['cell', 'warning', '2 cells are at the warning level: query W (VictoriaMetrics)'],
      ['cell', 'stale', '1 cell shows old data: query S (VictoriaMetrics)'],
    ]);
  });

  it('formats remaining setup kinds accurately', () => {
    const report: ReportEntry[] = [
      {
        kind: 'schema',
        path: 'classes.r.freshness',
        message: 'Use a duration such as 5m, or a cadence factor such as 3x.',
      },
      { kind: 'schema', path: 'version', message: 'Invalid literal value, expected 4' },
      { kind: 'class-cycle', cls: 'a' },
      { kind: 'class-invalid-parent', cls: 'b' },
      { kind: 'class-no-match', cls: 'abs', cellIds: ['n1'] },
      { kind: 'unknown-class', bind: 'missing', cellIds: ['n1'] },
      { kind: 'unknown-ref', cls: 'r', path: 'classes.r.status', refId: 'Z' },
      {
        kind: 'matcher-error',
        cls: 'r',
        path: 'classes.r.status',
        text: 'a=~"("',
        message: 'bad regex',
        cellIds: ['n1'],
      },
      { kind: 'template-unresolved', cls: 'r', path: 'classes.r.url', cellIds: ['n1'] },
      { kind: 'end-ambiguous', cls: 'l', cellIds: ['e1'] },
      { kind: 'many-fields', refId: 'A', message: 'Use the first numeric field of each frame.' },
      { kind: 'invalid-series', refId: 'B', message: 'The data must have one time column.' },
      { kind: 'duplicate-series', refId: 'A', labels: { host: 'rtr-a' } },
      { kind: 'unit-mismatch', cls: 'l', use: 'classes.l.rows[0]', units: ['bps', 'percent'], cellIds: ['e1'] },
      { kind: 'capacity-fallback', cls: 'l', reason: 'not a rate', refId: 'S', cellIds: ['e1'] },
      { kind: 'capacity-fallback', cls: 'l', reason: 'no series', refId: 'S2', cellIds: ['e1'] },
      { kind: 'bad-cap', attr: 'cap', value: '1Gbps', cellIds: ['e1'] },
      { kind: 'cap-conflict', cap: '1G', capacity: '10G', cellIds: ['e1'] },
      { kind: 'no-edge-ends', reason: 'compressed page', cellIds: ['e1'] },
      { kind: 'unused-field', cls: 'r', field: 'up', cellIds: ['n1'] },
    ];
    const list = run({ bound: { report, uses: new Map() }, index: indexOf('n1', 'e1'), editing: true });
    const summaries = list.map((p) => p.summary);
    expect(summaries).toEqual(
      expect.arrayContaining([
        'Class "r": freshness is not valid',
        'Config setting version is not valid',
        'Class "a" extends itself in a loop',
        'Class "b" extends a class that is not valid',
        'Class "abs" has no match rule (1 cell)',
        '1 cell uses the unknown class "missing"',
        'Class "r" uses unknown query Z',
        'Class "r": a regex is not valid (1 cell)',
        '1 cell: a link or a text has no value to show',
        '1 link gets no data from its source end',
        'Query A (VictoriaMetrics) has extra number columns',
        'Cannot read the data of query B (VictoriaMetrics)',
        'Query A (VictoriaMetrics) returns the same series two times',
        '1 cell shows "Mixed units": class "l", rows[0]',
        '1 link has no speed from the query: class "l"',
        'Link speed cap="1Gbps" is not valid (1 cell)',
        '1 cell has two different link speeds',
        '1 link cannot read its end devices',
        'Link setting "up" has no effect on 1 cell',
      ])
    );
    const notRate = list.find((p) => p.details.includes('not a data rate'))!;
    expect(notRate.details).toContain('The unit of the speed query is not a data rate.');
    expect(notRate.details).toContain('Query: query S (VictoriaMetrics).');
    expect(notRate.details).not.toContain('(query S (');
    expect(notRate.details).toContain('Set the field unit of the speed query to bit/s.');
    const noSeriesCap = list.find((p) => p.details.includes('No action if the links are down'))!;
    expect(noSeriesCap.details).toContain('The speed query has no data for these links now.');
    expect(noSeriesCap.details).toContain('Query: query S2 (VictoriaMetrics).');
    expect(noSeriesCap.details).not.toContain('(query S2 (');
  });

  it('uses singular and plural forms for no-edge-ends', () => {
    const one = run({
      bound: { report: [{ kind: 'no-edge-ends', reason: 'compressed page', cellIds: ['e1'] }], uses: new Map() },
      index: indexOf('e1'),
      editing: true,
    });
    expect(one[0].summary).toBe('1 link cannot read its end devices');
    const two = run({
      bound: {
        report: [{ kind: 'no-edge-ends', reason: 'compressed page', cellIds: ['e1', 'e2'] }],
        uses: new Map(),
      },
      index: indexOf('e1', 'e2'),
      editing: true,
    });
    expect(two[0].summary).toBe('2 links cannot read their end devices');
  });

  it('subtracts the time-shift lag from stale age on a shifted relative range', () => {
    // Time range ends at now-1h (lag = 1h), freshness limit 5m, sample at t = 1_000_000.
    // Stale deadline is sampleAt + 5m + 1h = 4_900_000. At now = 4_960_000 (1m past deadline), age is 6m, not 1h 6m.
    const sampleAt = 1_000_000;
    const lagMs = 3_600_000;
    const limitMs = 300_000;
    const list = run({
      patches: new Map([
        statusPatch('n1', {
          state: 'stale',
          refId: 'A',
          kind: 'stale',
          stale: { sampleAt, freshnessMs: limitMs, relativeRange: true, lagMs },
        }),
      ]),
      index: indexOf('n1'),
    });
    expect(list).toHaveLength(1);
    const details = formatProblemParts(list[0], sampleAt + limitMs + lagMs + 60_000)
      .map((part) => part.text)
      .join('');
    expect(details).toContain('The last value is 6m old. The limit is 5m.');
  });

  it('produces no problem for an unsettled query still loading during a partial Loading state (frames from another refId)', () => {
    const partialLoading: PanelData = {
      state: LoadingState.Loading,
      series: [{ refId: 'A', length: 1, fields: [] }],
      timeRange: { from: dateTime(0), to: dateTime(1000), raw: { from: 'now-1h', to: 'now' } },
      request: { targets: [{ refId: 'A' }, { refId: 'B' }] } as never,
    };
    const snapB = panelQueries(partialLoading, new Set()).query('B');
    expect(snapB.state).toBe('loading');
    const status = statusOfUse(snapB, [], { refId: 'B', missing: 'down', theme: createTheme() });
    expect(status.kind).toBe('loading');
    const list = run({
      patches: new Map([['n1', { cellId: 'n1', urls: [], status }]]),
      index: indexOf('n1'),
      data: partialLoading,
    });
    expect(list).toEqual([]);
  });

  it('omits empty Error line when a failure has blank error text', () => {
    const list = run({
      bound: {
        report: [{ kind: 'query-unavailable', refId: 'A', state: 'error', message: '' }],
        uses: new Map([['n1', [useOf('status', 'A', 'classes.r.status')]]]),
      },
      data: {
        errors: [{ refId: 'A', message: '   ' }],
        timeRange: defaultRange(),
      },
      index: indexOf('n1'),
    });
    expect(list).toHaveLength(1);
    expect(list[0].details).not.toContain('Error:');
  });

  it('marks query expressions and datasource errors as literal parts so backticks stay verbatim', () => {
    const queryInfo = (refId: string) => ({
      refId,
      datasource: 'MySQL',
      datasourceKind: 'name' as const,
      expression: 'SELECT `host` FROM t',
    });
    const list = run({
      patches: new Map([statusPatch('n1', { state: 'missing', kind: 'no-data-nodata', refId: 'A' })]),
      index: indexOf('n1'),
      editing: true,
      queryInfo,
    });
    expect(list).toHaveLength(1);
    const parts = formatProblemParts(list[0]);
    expect(parts.some((p) => p.kind === 'literal' && p.text.includes('SELECT `host` FROM t'))).toBe(true);
    expect(parts.some((p) => p.kind === 'prose' && p.text.includes('`match`'))).toBe(true);
  });
});

describe('the setup entries of a failed query', () => {
  const capacity: ReportEntry = { kind: 'capacity-fallback', cls: 'link', reason: 'query failed', cellIds: ['l1'] };
  const noSeries: ReportEntry = { kind: 'capacity-fallback', cls: 'link', reason: 'no series', cellIds: ['l1'] };
  const failedEntry: ReportEntry = { kind: 'query-unavailable', refId: 'a', state: 'error', message: 'x' };
  const setupLines = (report: ReportEntry[], errors: DataQueryError[]) =>
    run({ bound: { report, uses: new Map() }, data: { errors, timeRange: defaultRange() }, editing: true })
      .filter((p) => p.group === 'setup')
      .map((p) => p.details);

  it('drops the failed queries, and a capacity "query failed" only when a failed query shows', () => {
    const failed = setupLines([failedEntry, capacity, noSeries], [{ refId: 'a', message: 'x' }]);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain('The speed query has no data for these links now.');
    expect(setupLines([capacity], [])).toEqual([expect.stringContaining('(query failed)')]);
  });
});
