import { describe, expect, it } from 'vitest';
import type { DataQueryRequest } from '@grafana/data';
import type { ReportEntry } from '../binding/report';
import {
  classifyFailure,
  describeQueries,
  failedQueries,
  groupQueryFailures,
  otherEntries,
  PANEL_REQUEST,
} from './queryFailures';

const request = (targets: Array<Record<string, unknown>>) => ({ targets }) as unknown as DataQueryRequest;
const NAMES: Record<string, string> = { vm: 'VictoriaMetrics', pg: 'Inventory DB' };
const name = (ref: unknown) => (typeof ref === 'string' ? NAMES[ref] : NAMES[(ref as { uid: string }).uid]);

describe('describeQueries', () => {
  it('names the datasource of each refId with datasourceKind name and applies variables to its expression', () => {
    const info = describeQueries(
      request([
        { refId: 'up', datasource: { uid: 'vm', type: 'prometheus' }, expr: 'up{site="$site"}' },
        { refId: 'inv', datasource: { uid: 'pg', type: 'postgres' }, rawSql: 'SELECT *\n  FROM ports' },
      ]),
      name,
      (t) => t.replace('$site', 'lab')
    );
    expect(info('up')).toEqual({ datasource: 'VictoriaMetrics', datasourceKind: 'name', expression: 'up{site="lab"}' });
    expect(info('inv')).toEqual({
      datasource: 'Inventory DB',
      datasourceKind: 'name',
      expression: 'SELECT * FROM ports',
    });
  });

  it('distinguishes raw uid/type from the panel datasource fallback, and omits empty expressions', () => {
    const info = describeQueries(
      request([
        { refId: 'a', datasource: { uid: 'gone', type: 'prometheus' }, expr: '' },
        { refId: 'b', expr: 'up' },
      ]),
      name
    );
    expect(info('a')).toEqual({ datasource: 'gone', datasourceKind: 'raw', expression: undefined });
    expect(info('b')).toEqual({ datasource: 'The panel datasource', datasourceKind: 'panel', expression: 'up' });
    expect(describeQueries(undefined, name)('x')).toEqual({
      datasource: 'The panel datasource',
      datasourceKind: 'panel',
      expression: undefined,
    });
  });

  it('names a datasource given as a variable by the datasource it selects, with the scoped variables', () => {
    const seen: unknown[] = [];
    const info = describeQueries(
      {
        ...request([{ refId: 'a', datasource: { uid: '${ds}' }, expr: 'rate(x[$__interval])' }]),
        scopedVars: { __interval: { value: '1m' } },
      } as never,
      name,
      (t, scoped) => {
        seen.push(scoped);
        return t.replace('${ds}', 'vm').replace('$__interval', String(scoped?.__interval?.value));
      }
    );
    expect(info('a')).toEqual({ datasource: 'VictoriaMetrics', datasourceKind: 'name', expression: 'rate(x[1m])' });
    expect(seen[0]).toEqual({ __interval: { value: '1m' } });
  });

  it('cuts a long expression', () => {
    const expr = `sum(${'x'.repeat(300)})`;
    const { expression } = describeQueries(request([{ refId: 'a', expr }]), name)('a');
    expect(expression).toHaveLength(160);
    expect(expression!.endsWith('…')).toBe(true);
  });
});

describe('classifyFailure', () => {
  it.each([
    ['Post "http://vm:8428/api/v1/query_range": dial tcp: lookup vm on 127.0.0.11:53: no such host', { kind: 'dns' }],
    ['dial tcp 192.0.2.10:8428: connect: connection refused', { kind: 'refused' }],
    ['dial tcp 192.0.2.10:8428: connect: no route to host', { kind: 'no-route' }],
    ['context deadline exceeded (Client.Timeout exceeded while awaiting headers)', { kind: 'timeout' }],
    ['401 Unauthorized', { kind: 'unauthorized' }],
    ['403 Forbidden', { kind: 'forbidden' }],
    ['datasource not found', { kind: 'not-found' }],
    ['502 Bad Gateway', { kind: 'server-error', status: 502 }],
    ['Service Unavailable', { kind: 'server-error' }],
    ['bad_data: 1:5: parse error: unexpected "}"', { kind: 'syntax' }],
    ['parse error at line 1, col 500: unexpected "}"', { kind: 'syntax' }],
    ['query timed out in expression evaluation', { kind: 'expensive' }],
    ['pq: column "id" does not exist: SELECT * FROM t WHERE id = 401 LIMIT 500', { kind: 'other' }],
    ['request failed, status code: 502', { kind: 'server-error', status: 502 }],
    ['Invalid API key', { kind: 'unauthorized' }],
    [
      'error when executing query="vector(" on the time range: singleExpr: unexpected token ""; unparsed data: ""',
      { kind: 'syntax' },
    ],
    ['SyntaxError: JSON parse error: Unexpected token < in JSON at position 0', { kind: 'other' }],
    ['something else', { kind: 'other' }],
  ])('%s', (message, expected) => {
    expect(classifyFailure(message)).toEqual(expected);
  });
});

describe('groupQueryFailures', () => {
  const info = describeQueries(
    request([
      { refId: 'up', datasource: { uid: 'vm' }, expr: 'up' },
      { refId: 'load', datasource: { uid: 'vm' }, expr: 'node_load1' },
      { refId: 'inv', datasource: { uid: 'pg' }, rawSql: 'SELECT 1' },
    ]),
    name
  );
  const down = 'dial tcp: lookup vm: no such host';

  it('gives one group for each datasource and cause, with each refId once', () => {
    const groups = groupQueryFailures(
      [
        { refId: 'up', message: down },
        { refId: 'load', message: down },
        { refId: 'up', message: down },
        { refId: 'inv', message: '401 Unauthorized' },
      ],
      info
    );
    expect(groups).toEqual([
      {
        datasource: 'VictoriaMetrics',
        datasourceKind: 'name',
        causeKind: 'dns',
        details: down,
        queries: [
          { refId: 'up', expression: 'up' },
          { refId: 'load', expression: 'node_load1' },
        ],
      },
      {
        datasource: 'Inventory DB',
        datasourceKind: 'name',
        causeKind: 'unauthorized',
        details: '401 Unauthorized',
        queries: [{ refId: 'inv', expression: 'SELECT 1' }],
      },
    ]);
  });
});

describe('failedQueries', () => {
  const unavailable = (refId: string): ReportEntry => ({
    kind: 'query-unavailable',
    refId,
    state: 'error',
    message: 'Panel query failed.',
  });
  const report = [
    unavailable('a'),
    unavailable('b'),
    { kind: 'query-unavailable', refId: 'c', state: 'loading', message: 'Loading data' } as ReportEntry,
  ];

  it('gives each refId its own error, else the request-wide one, and skips a query that loads', () => {
    expect(failedQueries(report, { errors: [{ refId: 'a', message: 'own' }, { message: 'wide' }] })).toEqual([
      { refId: 'a', message: 'own' },
      { refId: 'b', message: 'wide', requestWide: true },
    ]);
  });

  it('reads the deprecated error of Grafana 12.3 and 12.4, and keeps the report text with no error', () => {
    expect(failedQueries([unavailable('a')], { error: { message: 'dial tcp: no such host' } })).toEqual([
      { refId: 'a', message: 'dial tcp: no such host', requestWide: true },
    ]);
    expect(failedQueries([unavailable('a')], {})).toEqual([
      { refId: 'a', message: 'Panel query failed.', requestWide: true },
    ]);
  });
});

describe('a failed query that no cell uses', () => {
  const used: ReportEntry = { kind: 'query-unavailable', refId: 'up', state: 'error', message: 'Panel query failed.' };
  const targets = [
    { refId: 'up', expr: 'up' },
    { refId: 'broken', expr: 'rate(up[5m]' },
    { refId: 'fine', expr: 'up' },
    { refId: 'off', expr: 'x', hide: true },
  ];

  it('comes from the errors of the request, marked unused; a query with no error and a hidden query do not', () => {
    expect(
      failedQueries([used], {
        errors: [
          { refId: 'up', message: 'own' },
          { refId: 'broken', message: 'bad_data: parse error' },
          { refId: 'off', message: 'x' },
        ],
        request: { targets },
      })
    ).toEqual([
      { refId: 'up', message: 'own' },
      { refId: 'broken', message: 'bad_data: parse error', unused: true },
    ]);
  });

  it('takes a request-wide error for each query of the request', () => {
    expect(
      failedQueries([], { error: { message: 'connection refused' }, request: { targets } }).map((f) => f.refId)
    ).toEqual(['up', 'broken', 'fine']);
  });

  it('skips a Grafana expression and the queries it reads', () => {
    expect(
      failedQueries([], {
        errors: [
          { refId: 'A', message: 'bad' },
          { refId: 'B', message: 'bad' },
          { refId: 'C', message: 'bad' },
          { refId: 'D', message: 'bad' },
          { refId: 'E', message: 'bad' },
        ],
        request: {
          targets: [
            { refId: 'A', expr: 'x' } as never,
            { refId: 'B', datasource: { type: '__expr__', uid: '__expr__' }, expression: '$A * 8' } as never,
            { refId: 'C', expr: 'y' } as never,
            { refId: 'R', datasource: { uid: '__expr__' }, expression: 'C' } as never,
            { refId: 'D', expr: 'z' } as never,
            {
              refId: 'K',
              datasource: { uid: '__expr__' },
              conditions: [{ query: { params: ['E'] } }],
            } as never,
            { refId: 'E', expr: 'w' } as never,
          ],
        },
      }).map((f) => f.refId)
    ).toEqual(['D']);
  });
});

describe('a request-wide error', () => {
  const info = describeQueries(
    request([
      { refId: 'up', datasource: { uid: 'vm' }, expr: 'up' },
      { refId: 'inv', datasource: { uid: 'pg' }, rawSql: 'SELECT 1' },
    ]),
    name
  );

  it('marks datasourceKind as request-wide when its queries use more than one datasource', () => {
    const groups = groupQueryFailures(
      [
        { refId: 'up', message: 'connection refused', requestWide: true },
        { refId: 'inv', message: 'connection refused', requestWide: true },
      ],
      info
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].datasource).toBe(PANEL_REQUEST);
    expect(groups[0].datasourceKind).toBe('request-wide');
    expect(groups[0].requestWide).toBe(true);
  });

  it('names the datasource when all its queries use one', () => {
    const [group] = groupQueryFailures([{ refId: 'up', message: 'connection refused', requestWide: true }], info);
    expect(group.datasource).toBe('VictoriaMetrics');
    expect(group.datasourceKind).toBe('name');
    expect(group.requestWide).toBe(true);
  });
});

describe('otherEntries', () => {
  const capacity: ReportEntry = { kind: 'capacity-fallback', cls: 'link', reason: 'query failed', cellIds: ['l1'] };
  const noSeries: ReportEntry = { kind: 'capacity-fallback', cls: 'link', reason: 'no series', cellIds: ['l1'] };
  const failedEntry: ReportEntry = { kind: 'query-unavailable', refId: 'a', state: 'error', message: 'x' };

  it('drops the failed queries, and a capacity "query failed" only when a failed query shows', () => {
    expect(otherEntries([failedEntry, capacity, noSeries], [{ refId: 'a', message: 'x' }])).toEqual([noSeries]);
    expect(otherEntries([capacity], [])).toEqual([capacity]);
  });
});
