import { createTheme, dateTime, FieldType, LoadingState, type DataFrame, type Labels } from '@grafana/data';
import { describe, expect, it } from 'vitest';
import { cellMetaFromAttrs } from '../adapter/portograph';
import { panelQueries } from '../query/panelQueries';
import { validateConfig } from '../config/validate';
import type { CellEntry, CellIndex } from '../types';
import { bind, boundUse } from './bind';
import { seriesOf } from './boundTestKit';
import { candidatesFor, type Candidate } from './candidates';
import { bindContextFor } from './context';
import { endContextOf } from './edgeEnds';

type Cell = [id: string, attrs: Record<string, string>, edge?: boolean];

function frame(labels: Labels, refId = 'up'): DataFrame {
  return {
    refId,
    length: 1,
    fields: [
      { name: 'Time', type: FieldType.time, config: {}, values: [1000] },
      { name: 'Value', type: FieldType.number, config: {}, labels, values: [1] },
    ],
  };
}

function setup(match: Record<string, string | string[]>, cells: Cell[], frames: DataFrame[], xml?: string) {
  const index: CellIndex = new Map(
    cells.map(([id, attrs, edge]) => [id, { meta: cellMetaFromAttrs(id, attrs, edge ?? false) } as CellEntry])
  );
  const timeRange = { from: dateTime(0), to: dateTime(1000), raw: { from: dateTime(0), to: dateTime(1000) } };
  const data = { state: LoadingState.Done, series: frames, timeRange };
  const result = bind({
    index,
    xml,
    validated: validateConfig({ version: 4, classes: { host: { match, status: 'up' } } }),
    data,
    ctx: bindContextFor({
      theme: createTheme(),
      replaceVariables: (s) => s,
      timeZone: 'utc',
      linkWidth: { min: 2, max: 10 },
    }),
  });
  const queries = panelQueries(data);
  const ctx = { index, ends: endContextOf(xml, index) };
  return {
    result,
    ctx,
    candidates: (id = 'a') => candidatesFor(id, result, (refId) => queries.query(refId).series, ctx),
    after: (candidate: Candidate) =>
      setup(
        match,
        cells.map(([id, attrs, edge]): Cell => [
          id,
          id === candidate.target ? { ...attrs, [candidate.attr]: candidate.value } : attrs,
          edge,
        ]),
        frames,
        xml
      ).result,
  };
}

describe('candidatesFor', () => {
  it('does not read sample arrays again for a stable query result', () => {
    const input = frame({ job: 'node-rtr-a' });
    const { candidates } = setup({ key: 'job' }, [['a', { bind: 'host', key: 'wrong' }]], [input]);
    let reads = 0;
    for (const field of input.fields) {
      const value = field.values[0];
      Object.defineProperty(field.values, '0', {
        get: () => {
          reads++;
          return value;
        },
        configurable: true,
      });
    }
    const first = candidates();
    const afterFirst = reads;
    expect(first.map((c) => c.value)).toEqual(['node-rtr-a']);
    expect(afterFirst).toBe(0);
    expect(candidates()).toEqual(first);
    expect(reads).toBe(afterFirst);
  });

  it('reads the new result after a refresh', () => {
    const cells: Cell[] = [['a', { bind: 'host', key: 'wrong' }]];
    for (const job of ['node-rtr-a', 'node-rtr-b']) {
      const { candidates } = setup({ key: 'job' }, cells, [frame({ job })]);
      expect(candidates().map((candidate) => candidate.value)).toEqual([job]);
    }
  });

  it.each(['id', 'label', 'placeholders', 'pg-id', 'pg-node', 'xml', 'xmlData', 'XMLDATA'])(
    'does not propose the reserved attribute %s, directly or through an end',
    (name) => {
      const direct = setup({ [name]: 'job' }, [['a', { bind: 'host', [name]: 'old' }]], [frame({ job: 'new' })]);
      const xml =
        '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
        '<mxCell id="pa" parent="1"/><mxCell id="pb" parent="1"/>' +
        '<mxCell id="a" edge="1" parent="1" source="pa" target="pb"/></root></mxGraphModel>';
      const geometric = setup(
        { id: `job="\${to.${name}}"` },
        [
          ['pa', {}],
          ['pb', { [name]: 'old' }],
          ['a', { bind: 'host' }, true],
        ],
        [frame({ job: 'new' })],
        xml
      );
      expect(direct.candidates()).toEqual([]);
      expect(geometric.candidates()).toEqual([]);
    }
  );

  it('checks the lowercase attribute write that the editor makes', () => {
    const { candidates } = setup({ KEY: 'job' }, [['a', { bind: 'host', KEY: 'old' }]], [frame({ job: 'new' })]);
    expect(candidates()).toEqual([]);
  });

  it.each([
    { job: 'new', other: 'old' },
    { job: 'old', other: 'new' },
  ])('rejects a repair when aliases disagree after the write: %j', (labels) => {
    const xml =
      '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="pa" parent="1"/><mxCell id="pb" parent="1"/>' +
      '<mxCell id="a" edge="1" parent="1" source="pa" target="pb"/></root></mxGraphModel>';
    const { candidates } = setup(
      { key: 'other', id: 'job="${to.key}"' },
      [
        ['pa', {}],
        ['pb', { key: 'old' }],
        ['a', { bind: 'host' }, true],
      ],
      [frame(labels)],
      xml
    );
    expect(candidates()).toEqual([]);
  });

  it('offers an alias repair only when a fresh bind selects the series after the write', () => {
    const xml =
      '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="pa" parent="1"/><mxCell id="pb" parent="1"/>' +
      '<mxCell id="a" edge="1" parent="1" source="pa" target="pb"/></root></mxGraphModel>';
    const labels = { job: 'new', other: 'new' };
    const { candidates, after } = setup(
      { key: 'other', id: 'job="${to.key}"' },
      [
        ['pa', {}],
        ['pb', { key: 'old' }],
        ['a', { bind: 'host' }, true],
      ],
      [frame(labels)],
      xml
    );
    const found = candidates();
    expect(found.map(({ target, attr, value }) => ({ target, attr, value }))).toEqual([
      { target: 'pb', attr: 'key', value: 'new' },
    ]);
    for (const candidate of found) {
      expect(seriesOf(after(candidate), 'a', candidate.use)?.map((s) => s.labels)).toEqual([labels]);
    }
  });

  it('never proposes changes to the class or measured-end controls', () => {
    const xml =
      '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="pa" parent="1"/><mxCell id="pb" parent="1"/>' +
      '<mxCell id="a" edge="1" parent="1" source="pa" target="pb"/></root></mxGraphModel>';
    const link = setup(
      { at: 'side', key: 'job' },
      [
        ['pa', { key: 'node-rtr-a' }],
        ['pb', { key: 'node-rtr-b' }],
        ['a', { bind: 'host', at: 'source' }, true],
      ],
      [frame({ side: 'target', job: 'node-rtr-a' })],
      xml
    );
    const cls = setup({ bind: 'job' }, [['a', { bind: 'host' }]], [frame({ job: 'unknown-class' })]);
    expect(link.candidates()).toEqual([]);
    expect(cls.candidates()).toEqual([]);
  });

  it('offers an orphan series for a wrong key', () => {
    const { candidates } = setup(
      { key: 'job' },
      [['a', { bind: 'host', key: 'wrong' }]],
      [frame({ job: 'node-rtr-a' })]
    );
    expect(candidates()).toEqual([
      {
        use: 'classes.host.status',
        target: 'a',
        attr: 'key',
        value: 'node-rtr-a',
        labels: { job: 'node-rtr-a' },
        via: 'orphan',
      },
    ]);
  });

  it('offers both devices for a wrong port, with orphans before a selected series', () => {
    const { candidates } = setup(
      { key: 'job', port: 'device' },
      [
        ['a', { bind: 'host', key: 'node-rtr-a', port: 'wrong' }],
        ['b', { bind: 'host', key: 'node-rtr-a', port: 'eth1' }],
      ],
      [
        frame({ job: 'node-rtr-a', device: 'eth1' }),
        frame({ job: 'node-rtr-a', device: 'eth2' }),
        frame({ job: 'node-rtr-b', device: 'eth3' }),
      ]
    );
    expect(candidates().map(({ attr, value, via }) => ({ attr, value, via }))).toEqual([
      { attr: 'port', value: 'eth2', via: 'orphan' },
      { attr: 'port', value: 'eth1', via: 'any' },
    ]);
  });

  it('changes only the failed matcher and rejects series that fail both matchers', () => {
    const { candidates } = setup(
      { key: 'job', port: 'device' },
      [['a', { bind: 'host', key: 'wrong', port: 'eth1' }]],
      [frame({ job: 'node-rtr-b', device: 'eth2' }), frame({ job: 'node-rtr-a', device: 'eth1' })]
    );
    expect(candidates().map(({ attr, value }) => ({ attr, value }))).toEqual([{ attr: 'key', value: 'node-rtr-a' }]);
  });

  it('offers a missing attribute when no cell gives it, and checks the other matcher', () => {
    const { candidates, result } = setup(
      { key: 'job', port: 'device' },
      [['a', { bind: 'host', key: 'node-rtr-a' }]],
      [frame({ job: 'node-rtr-a', device: 'eth1' }), frame({ job: 'node-rtr-b', device: 'eth2' })]
    );
    expect(boundUse(result.cells.get('a'), 'classes.host.status')?.problem).toEqual({
      kind: 'missing-attr',
      reason: 'Missing attribute port',
      attr: 'port',
    });
    expect(candidates().map(({ attr, value }) => ({ attr, value }))).toEqual([{ attr: 'port', value: 'eth1' }]);
  });

  it('does not derive attribute values from regex matchers', () => {
    const { candidates } = setup(
      { key: 'job=~"${key}.*"' },
      [['a', { bind: 'host', key: 'wrong' }]],
      [frame({ job: 'node-rtr-a' })]
    );
    expect(candidates()).toEqual([]);
  });

  it.each([undefined, 'target'])('targets the measured end cell of a link with at=%s', (at) => {
    const xml =
      '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="pa" parent="1"/><mxCell id="pb" parent="1"/>' +
      '<mxCell id="a" edge="1" parent="1" source="pa" target="pb"/></root></mxGraphModel>';
    const { candidates, result } = setup(
      { key: 'job', port: 'device' },
      [
        ['pa', {}],
        ['pb', { key: 'node-rtr-a', port: 'wrong' }],
        ['a', { bind: 'host', ...(at ? { at } : {}) }, true],
      ],
      [frame({ job: 'node-rtr-a', device: 'eth1' })],
      xml
    );
    expect(result.cells.get('a')?.measured?.end).toBe('target');
    expect(candidates().map(({ target, attr, value }) => ({ target, attr, value }))).toEqual([
      { target: 'pb', attr: 'port', value: 'eth1' },
    ]);
  });

  it('keeps the fixed series order, then limits the result to eight suggestions', () => {
    const frames = Array.from({ length: 12 }, (_, i) => frame({ job: `node-${String(11 - i).padStart(2, '0')}` }));
    const { candidates } = setup({ key: 'job' }, [['a', { bind: 'host', key: 'wrong' }]], frames);
    expect(candidates().map((c) => c.value)).toEqual([
      'node-00',
      'node-01',
      'node-02',
      'node-03',
      'node-04',
      'node-05',
      'node-06',
      'node-07',
    ]);
  });

  it('keeps series order when different series fail different matchers', () => {
    const { candidates } = setup(
      { key: 'job', port: 'device' },
      [['a', { bind: 'host', key: 'node-rtr-a', port: 'eth2' }]],
      [frame({ job: 'node-rtr-b', device: 'eth2' }), frame({ job: 'node-rtr-a', device: 'eth1' })]
    );
    expect(candidates().map((c) => c.value)).toEqual(['eth1', 'node-rtr-b']);
  });

  it('does not read inherited label properties, including constructor', () => {
    const inherited: Labels = Object.create({ constructor: 'node-rtr-a' });
    const own: Labels = Object.create(null);
    Object.defineProperty(own, 'constructor', { value: 'node-rtr-b', enumerable: true });
    const { candidates } = setup(
      { key: 'constructor' },
      [['a', { bind: 'host', key: 'wrong' }]],
      [frame(inherited), frame(own)]
    );
    expect(candidates().map((c) => c.value)).toEqual(['node-rtr-b']);
  });

  it('returns no suggestions without frames, for a matching use, or for an unknown cell', () => {
    const empty = setup({ key: 'job' }, [['a', { bind: 'host', key: 'wrong' }]], []);
    const matched = setup(
      { key: 'job' },
      [['a', { bind: 'host', key: 'node-rtr-a' }]],
      [frame({ job: 'node-rtr-a' }), frame({ job: 'node-rtr-b' })]
    );
    expect(empty.candidates()).toEqual([]);
    expect(matched.candidates()).toEqual([]);
    expect(matched.candidates('unknown')).toEqual([]);
  });

  it('deduplicates equal repairs without losing orphan preference', () => {
    const { candidates } = setup(
      { key: 'job' },
      [['a', { bind: 'host', key: 'wrong' }]],
      [frame({ job: 'node-rtr-a', site: 'a' }), frame({ job: 'node-rtr-a', site: 'b' })]
    );
    expect(candidates().map((c) => c.value)).toEqual(['node-rtr-a']);
  });

  it('does not throw when a label has an unexpected value', () => {
    const labels = { job: 'node-rtr-a' };
    const { candidates } = setup({ key: 'job' }, [['a', { bind: 'host', key: 'wrong' }]], [frame(labels)]);
    Object.assign(labels, { invalid: BigInt(1), missing: undefined });
    expect(candidates().map((c) => c.value)).toEqual(['node-rtr-a']);
  });

  it('extracts the attribute value from an equality template', () => {
    const { candidates } = setup(
      { key: 'job="node-${key}"' },
      [['a', { bind: 'host', key: 'wrong' }]],
      [frame({ job: 'node-rtr-a' })]
    );
    expect(candidates().map((c) => c.value)).toEqual(['rtr-a']);
  });

  it('targets an explicit geometric end and returns its attribute name', () => {
    const xml =
      '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="pa" parent="1"/><mxCell id="pb" parent="1"/>' +
      '<mxCell id="a" edge="1" parent="1" source="pa" target="pb"/></root></mxGraphModel>';
    const { candidates } = setup(
      { id: 'job="${to.key}"' },
      [
        ['pa', {}],
        ['pb', { key: 'wrong' }],
        ['a', { bind: 'host' }, true],
      ],
      [frame({ job: 'node-rtr-a' })],
      xml
    );
    expect(candidates().map(({ target, attr, value }) => ({ target, attr, value }))).toEqual([
      { target: 'pb', attr: 'key', value: 'node-rtr-a' },
    ]);
  });
});
