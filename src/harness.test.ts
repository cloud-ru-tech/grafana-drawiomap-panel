import { createTheme, dateTime, FieldType, LoadingState, type PanelData } from '@grafana/data';
import { describe, expect, it } from 'vitest';
import { netL2Pilot } from './fixtures/pilots';

const names = [
  'attrOf',
  'bind',
  'buildCard',
  'buildCellIndex',
  'buildLegend',
  'candidatesFor',
  'cellMetas',
  'compileMatcher',
  'createIdentity',
  'edgeEnds',
  'endAttr',
  'endCap',
  'fnv1a',
  'historyOf',
  'identityNames',
  'inheritableNames',
  'isEndFree',
  'isOwnOnly',
  'linkAttr',
  'measuredEnd',
  'mountSvg',
  'ownerAttr',
  'sanitizeSvg',
  'setCellAttrs',
  'validateConfig',
];
const theme = createTheme();
const ctx = {
  theme,
  replaceVariables: (text: string) => text,
  display: (_series: unknown, value: number) => ({ numeric: value, text: String(value) }),
  linkWidth: { min: 2, max: 10 },
};

const PILOT_REFS = [
  'scrape_up',
  'host_cpu',
  'host_mem',
  'host_uptime',
  'lan_tx',
  'lan_rx',
  'unifi_port_speed',
  'lan_state',
];

function panelData(series: PanelData['series'] = []): PanelData {
  const timeRange = { from: dateTime(0), to: dateTime(120_000), raw: { from: dateTime(0), to: dateTime(120_000) } };
  return {
    state: LoadingState.Done,
    series,
    timeRange,
    request: { targets: PILOT_REFS.map((refId) => ({ refId })) } as never,
  };
}

async function pilot(data = panelData()) {
  const harness = await import('./harness');
  const svg = harness.sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg">
    <g data-cell-id="host" data-meta-bind="host" data-meta-key="host-a" data-meta-object_class="Server">
      <rect width="40" height="20"/><text>Host A</text>
    </g>
    <g data-cell-id="link" data-meta-bind="lan" data-meta-key="sw-a" data-meta-port="1"
       data-meta-cap="1G" data-meta-path_role="uplink">
      <path d="M 0 0 L 100 0" fill="none" pointer-events="stroke"/>
    </g>
  </svg>`);
  const index = harness.buildCellIndex(harness.mountSvg(document.createElement('div'), svg.svg));
  const validated = harness.validateConfig(netL2Pilot());
  const bound = harness.bind({ index, validated, data, ctx });
  return { harness, index, validated, bound, data };
}

describe('the consumer harness', () => {
  it('exports exactly the pinned names', async () => {
    expect(Object.keys(await import('./harness')).sort()).toEqual(names);
  });

  it('resolves cell and endpoint attributes through the shared resolver', async () => {
    const { attrOf, edgeEnds, endAttr, buildCellIndex, mountSvg } = await import('./harness');
    const index = buildCellIndex(
      mountSvg(
        document.createElement('div'),
        `<svg xmlns="http://www.w3.org/2000/svg">
      <g data-cell-id="node" data-meta-key="host-a"/>
      <g data-cell-id="port" data-meta-port="1"/>
      <g data-cell-id="link" data-meta-key="link-a"/>
    </svg>`
      )
    );
    const xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="node" parent="1"/><mxCell id="port" parent="node"/>
      <mxCell id="link" parent="1" edge="1" source="port" target="node"/>
    </root></mxGraphModel>`;
    let reads = 0;
    const context = { index, ...edgeEnds(xml, index) };
    const attrs = attrOf(() => {
      reads++;
      return context;
    })(index.get('link')!.meta);
    expect(attrs('id')).toBe('link');
    expect(attrs('key')).toBe('link-a');
    expect(attrs('missing')).toBeUndefined();
    expect(attrs('constructor')).toBeUndefined();
    expect(reads).toBe(0);
    expect(attrs('from.id')).toBe('port');
    expect(attrs('from.port')).toBe('1');
    expect(attrs('from.key')).toBe('host-a');
    expect(attrs('to.key')).toBe('host-a');
    expect(attrs('to.missing')).toBeUndefined();
    expect(endAttr('link', 'from', 'key', context)).toBe(attrs('from.key'));
  });

  it('validates and binds the network pilot with empty panel data without a schema entry', async () => {
    const { harness, index, validated, bound } = await pilot();
    expect(validated.parsed.config?.version).toBe(4);
    expect([...validated.report, ...bound.report].filter((entry) => entry.kind === 'schema')).toEqual([]);
    expect(harness.cellMetas(index).map((meta) => meta.id)).toEqual(['host', 'link']);
    expect([...bound.patches.keys()]).toEqual(['host', 'link']);
    expect(bound.report.some((entry) => entry.kind === 'no-series')).toBe(true);
    expect(bound.patches.get('host')?.status?.state).toBe('missing');
  });

  describe('the patches of bind', () => {
    const valueFrame = (refId: string, value: number): PanelData['series'][number] => ({
      refId,
      length: 1,
      fields: [
        { name: 'Time', type: FieldType.time, config: {}, values: [120_000] },
        { name: 'Value', type: FieldType.number, config: {}, labels: { job: 'host-a' }, values: [value] },
      ],
    });
    /** One cell with a status, a value text and a card row, and one cell with a card row only. */
    async function bound() {
      const harness = await import('./harness');
      const svg = harness.sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg">
        <g data-cell-id="host" data-meta-bind="host" data-meta-key="host-a"><rect width="40" height="20"/></g>
        <g data-cell-id="note" data-meta-bind="note" data-meta-key="host-a"><rect width="40" height="20"/></g>
      </svg>`);
      const input = {
        index: harness.buildCellIndex(harness.mountSvg(document.createElement('div'), svg.svg)),
        validated: harness.validateConfig({
          version: 4,
          classes: {
            host: {
              match: { key: 'job' },
              status: 'up',
              text: { query: 'temp' },
              rows: [{ kind: 'metadata', label: 'Job', text: '${key}' }],
            },
            note: { match: { key: 'job' }, rows: [{ kind: 'metadata', label: 'Job', text: '${key}' }] },
          },
        }),
        data: {
          ...panelData([valueFrame('up', 1), valueFrame('temp', 41)]),
          request: { targets: [{ refId: 'up' }, { refId: 'temp' }] } as never,
        },
        ctx,
      };
      return { input, patches: harness.bind(input).patches };
    }

    it('have the present fields: status, text and rows', async () => {
      const { patches } = await bound();
      const host = patches.get('host')!;
      expect(host.status).toMatchObject({ state: 'normal', refId: 'up', text: '1' });
      expect(host.text).toMatchObject({ status: 'ok', value: 41, text: '41' });
      expect(host.rows).toEqual([{ path: 'classes.host.rows[0]', kind: 'metadata', label: 'Job', text: 'host-a' }]);
    });

    it('give the same data under the earlier names that consumer scripts read', async () => {
      const { patches } = await bound();
      const host = patches.get('host')!;
      expect(host.status).toBeDefined();
      expect(host.text).toBeDefined();
      expect(host.rows).toHaveLength(1);
      expect(host.statusV4).toBe(host.status);
      expect(host.statusView).toBe(host.status);
      expect(host.shape).toBe(host.text);
      expect(host.rowsV4).toBe(host.rows);
      expect(host.statusV4?.state).toBe('normal');
      expect(host.statusV4?.severity).toBe(host.status?.state);
      expect(host.statusView?.severity).toBe('normal');
      // a cell with no status and no text has none under the earlier names
      const note = patches.get('note')!;
      expect(note.rowsV4).toBe(note.rows);
      expect(note.statusV4).toBeUndefined();
      expect(note.statusView).toBeUndefined();
      expect(note.shape).toBeUndefined();
    });

    it('give the earlier name of the state on the stale status of a relative range too', async () => {
      const harness = await import('./harness');
      const { input } = await bound();
      const timeRange = { ...input.data.timeRange, raw: { from: 'now-1h', to: 'now' } };
      const validated = harness.validateConfig({
        version: 4,
        freshness: '1m',
        classes: { host: { match: { key: 'job' }, status: 'up' } },
      });
      const host = harness.bind({ ...input, validated, data: { ...input.data, timeRange } }).patches.get('host')!;
      expect(host.staleAfter).toMatchObject({ at: 180_000, status: { state: 'stale' } });
      expect(host.staleAfter?.status.severity).toBe('stale');
      expect(host.status?.severity).toBe('normal');
    });

    it('keep the earlier names out of the keys, a copy and the JSON text of a patch', async () => {
      const { patches } = await bound();
      const host = patches.get('host')!;
      const earlier = ['statusV4', 'statusView', 'shape', 'rowsV4'];
      expect(Object.keys(host).filter((key) => earlier.includes(key))).toEqual([]);
      expect(Object.keys(host.status!)).not.toContain('severity');
      expect(Object.keys({ ...host }).sort()).toEqual(['cellId', 'rows', 'status', 'text', 'urls']);
      const json = JSON.stringify(host);
      for (const name of [...earlier, 'severity']) {
        expect(json).not.toContain(name);
      }
    });

    it('are the patches of the panel bind, which has only the present names', async () => {
      const { bind, patchesOf } = await import('./binding/bind');
      const { input, patches } = await bound();
      const panel = patchesOf(bind(input).cells);
      expect([...patches.keys()]).toEqual([...panel.keys()]);
      for (const [id, patch] of panel) {
        expect(patches.get(id)).toEqual(patch);
        for (const name of ['statusV4', 'statusView', 'shape', 'rowsV4']) {
          expect(name in patch, `${id}.${name}`).toBe(false);
        }
        expect(patch.status === undefined || !('severity' in patch.status)).toBe(true);
      }
    });
  });

  describe('the result of bind', () => {
    /** A link that reads its key from its source end, with a capacity, a failed match and an unknown query. */
    async function linked() {
      const harness = await import('./harness');
      const svg = harness.sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg">
        <g data-cell-id="sw" data-meta-key="sw-a"><rect width="40" height="20"/></g>
        <g data-cell-id="port" data-meta-port="1"><rect width="4" height="4"/></g>
        <g data-cell-id="host" data-meta-bind="host" data-meta-key="host-a"><rect width="40" height="20"/></g>
        <g data-cell-id="lost" data-meta-bind="host"><rect width="40" height="20"/></g>
        <g data-cell-id="other" data-meta-bind="nope"><rect width="40" height="20"/></g>
        <g data-cell-id="link" data-meta-bind="lan" data-meta-cap="1G">
          <path d="M 0 0 L 100 0" fill="none" pointer-events="stroke"/>
        </g>
      </svg>`);
      const xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
        <mxCell id="sw" parent="1"/><mxCell id="port" parent="sw"/><mxCell id="host" parent="1"/>
        <mxCell id="link" parent="1" edge="1" source="port" target="host"/>
      </root></mxGraphModel>`;
      const frame = (refId: string, labels: Record<string, string>): PanelData['series'][number] => ({
        refId,
        length: 1,
        fields: [
          { name: 'Time', type: FieldType.time, config: {}, values: [120_000] },
          { name: 'Value', type: FieldType.number, config: { unit: 'bps' }, labels, values: [1000] },
        ],
      });
      const input = {
        index: harness.buildCellIndex(harness.mountSvg(document.createElement('div'), svg.svg)),
        xml,
        validated: harness.validateConfig({
          version: 4,
          classes: {
            host: { match: { key: 'job' }, status: 'up', rows: [{ kind: 'value', query: 'gone' }] },
            lan: { match: { key: 'name', port: 'device' }, up: 'tx', down: 'rx' },
          },
        }),
        data: {
          ...panelData([
            frame('up', { job: 'host-a' }),
            frame('tx', { name: 'sw-a', device: '1' }),
            frame('rx', { name: 'sw-a', device: '1' }),
          ]),
          request: { targets: [{ refId: 'up' }, { refId: 'tx' }, { refId: 'rx' }] } as never,
        },
        ctx,
      };
      return { harness, input, result: harness.bind(input) };
    }

    it('has the bound cells of the panel bind: the patch, the uses with their series, and the class', async () => {
      const { bind } = await import('./binding/bind');
      const { input, result } = await linked();
      const panel = bind(input);
      expect([...result.boundCells.keys()]).toEqual([...panel.cells.keys()]);
      expect(result.byClass).toEqual(panel.byClass);
      expect(result.report).toEqual(panel.report);
      expect(result.deadlines).toEqual(panel.deadlines);
      for (const [id, cell] of panel.cells) {
        expect(result.boundCells.get(id), id).toEqual(cell);
      }
      const link = result.boundCells.get('link')!;
      expect(link.cls?.name).toBe('lan');
      expect(link.uses.map((u) => [u.use.path, u.series.length])).toEqual([
        ['classes.lan.up', 1],
        ['classes.lan.down', 1],
      ]);
      expect(link.measured).toMatchObject({ end: 'source', reason: 'only' });
      expect(link.capacity?.a2b).toMatchObject({ amount: 1e9, source: 'attr' });
      expect(link.inherited?.get('key')).toMatchObject({ value: 'sw-a', cellId: 'sw', via: 'end' });
      expect(link.matchOrigin).toBe('classes.lan.match');
      // a cell that cannot bind has only the patch that paints it as unavailable
      expect(result.boundCells.get('other')).toMatchObject({
        uses: [],
        patch: { unavailable: { reason: 'Unknown class' } },
      });
      expect(result.boundCells.get('other')?.cls).toBeUndefined();
    });

    it('keeps `cells` as the earlier map of each class to the ids of its cells', async () => {
      const { result } = await linked();
      expect(result.cells.get('host')).toEqual(['host', 'lost']);
      expect(result.cells.get('lan')).toEqual(['link']);
      expect([...result.cells]).toEqual([
        ['host', ['host', 'lost']],
        ['lan', ['link']],
      ]);
      // the present name of the same map
      expect(result.cells).toBe(result.byClass);
      // a cell id is not a key: the bound cells are in `boundCells`
      expect(result.cells.get('link')).toBeUndefined();
      expect(result.boundCells.get('link')?.cls?.name).toBe('lan');
    });

    it('has each earlier map as a view of the cells', async () => {
      const { result } = await linked();
      const { boundCells: cells } = result;
      const bound = [...cells].filter(([, cell]) => cell.cls);
      expect([...result.patches.keys()]).toEqual(['other', 'host', 'lost', 'link']);
      for (const [id, patch] of result.patches) {
        expect(patch, id).toBe(cells.get(id)!.patch);
      }
      expect([...result.uses.keys()]).toEqual(['host', 'lost', 'link']);
      expect([...result.series.keys()]).toEqual([...result.uses.keys()]);
      expect([...result.resolved.keys()]).toEqual([...result.uses.keys()]);
      for (const [id, cell] of bound) {
        expect(result.uses.get(id), id).toEqual(cell.uses.map((u) => u.use));
        expect([...result.series.get(id)!], id).toEqual(cell.uses.map((u) => [u.use.path, u.series]));
        expect(result.matchOrigins.get(id), id).toBe(cell.matchOrigin);
      }
      expect([...result.matchOrigins.keys()]).toEqual([...result.uses.keys()]);
      expect([...result.inherited]).toEqual([['link', cells.get('link')!.inherited]]);
      expect([...result.capacity]).toEqual([['link', cells.get('link')!.capacity]]);
      expect([...result.measured]).toEqual([['link', cells.get('link')!.measured]]);
      expect(result.uses.get('other')).toBeUndefined();
    });

    it('gives the resolved matchers of a use, or why its match fails, in the earlier shape', async () => {
      const { result } = await linked();
      expect(result.resolved.get('host')?.get('classes.host.status')).toEqual({
        matchers: [{ label: 'job', op: '=', value: 'host-a' }],
      });
      // an unknown query keeps its resolved matchers
      expect(result.resolved.get('host')?.get('classes.host.rows[0]')).toEqual({
        matchers: [{ label: 'job', op: '=', value: 'host-a' }],
      });
      expect(result.resolved.get('lost')?.get('classes.host.status')).toEqual({ problem: 'Missing attribute key' });
      // an unknown query whose match fails too keeps the reason of the match
      expect(result.resolved.get('lost')?.get('classes.host.rows[0]')).toEqual({ problem: 'Missing attribute key' });
      expect(result.boundCells.get('lost')?.uses[1]).toMatchObject({
        problem: { kind: 'unknown-query', reason: 'Unknown query' },
        matchProblem: { reason: 'Missing attribute key' },
      });
    });

    it('finds the candidates of a cell from the result', async () => {
      const { harness, input, result } = await linked();
      const frames = new Map<string, PanelData['series']>();
      for (const frame of input.data.series) {
        frames.set(frame.refId!, [...(frames.get(frame.refId!) ?? []), frame]);
      }
      const ends = { index: input.index, ...harness.edgeEnds(input.xml, input.index) };
      // `lost` has no key: the one series of `up` gives the value of the attribute
      expect(harness.candidatesFor('lost', result, frames, { index: input.index, ends })).toEqual([
        {
          use: 'classes.host.status',
          target: 'lost',
          attr: 'key',
          value: 'host-a',
          labels: { job: 'host-a' },
          via: 'any',
        },
      ]);
      expect(harness.candidatesFor('host', result, frames, { index: input.index, ends })).toEqual([]);
    });

    it('builds a card and a history from the result, with the context of earlier scripts', async () => {
      const { harness, input, result } = await linked();
      const context = { ...ctx, index: input.index, xml: input.xml, validated: input.validated, data: input.data };
      const card = harness.buildCard('link', result, context);
      expect(card.rows).toEqual([]);
      const use = result.uses.get('link')!.find((u) => u.kind === 'up')!;
      expect(harness.historyOf('link', use, result, context)).toMatchObject({ kind: 'history', state: 'ready' });
      // the config and the data of the context are not read: the row is the same without them
      const plain = harness.historyOf('link', use, result, { ...ctx, index: input.index });
      expect({ ...plain, format: undefined }).toEqual({
        ...harness.historyOf('link', use, result, context),
        format: undefined,
      });
    });
  });

  it('compiles v4 matches with cell attributes and anchored regex semantics', async () => {
    const { compileMatcher } = await import('./harness');
    const match = compileMatcher({ key: 'job=~"${key}:.*"' }, (name) => (name === 'key' ? 'host.a' : undefined));
    expect(match.ok).toBe(true);
    if (match.ok) {
      expect(match.test({ job: 'host.a:9100' })).toBe(true);
      expect(match.test({ job: 'hostXa:9100' })).toBe(false);
      expect(match.test({ job: 'other-host.a:9100' })).toBe(false);
    }
  });

  it('returns matcher schema errors and missing attributes', async () => {
    const { compileMatcher } = await import('./harness');
    expect(compileMatcher({ key: 'job="unterminated' }, () => undefined, 'classes.host.match')).toMatchObject({
      ok: false,
      errors: [{ path: 'classes.host.match.key' }],
    });
    expect(compileMatcher({ key: 'job' }, () => undefined)).toEqual({ ok: false, kind: 'missing-attr', attr: 'key' });
    expect(compileMatcher({ key: 'job=~"${key}["' }, () => 'host-a')).toMatchObject({
      ok: false,
      kind: 'matcher-error',
    });
  });

  it('reads the v4 history of one use through the card row helper', async () => {
    const { harness, index, validated, bound, data } = await pilot(
      panelData([
        {
          refId: 'host_cpu',
          length: 3,
          fields: [
            { name: 'Time', type: FieldType.time, config: {}, values: [0, 60_000, 120_000] },
            {
              name: 'Value',
              type: FieldType.number,
              config: { unit: 'percent' },
              labels: { job: 'host-a' },
              values: [10, null, 30],
            },
          ],
        },
      ])
    );
    const use = bound.uses.get('host')!.find((use) => use.refId === 'host_cpu')!;
    const context = { ...ctx, index, validated, data };
    const history = harness.historyOf('host', use, bound, context);
    const card = harness.buildCard('host', bound, context);
    expect(history).toMatchObject({
      kind: 'history',
      state: 'ready',
      domain: [0, 100],
      lines: [{ times: [0, 60_000, 120_000], values: [10, null, 30] }],
    });
    expect(history).toEqual({
      ...card.rows.find((row) => row.kind === 'history'),
      key: 'chart',
      format: expect.any(Function),
    });
  });

  it('keeps the label, unit and decimals of a value row and an updown direction in historyOf', async () => {
    const harness = await import('./harness');
    const { yDomain } = await import('./rows/domain');
    const svg = harness.sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg">
      <g data-cell-id="host" data-meta-bind="host" data-meta-key="host-a"><rect width="40" height="20"/></g>
    </svg>`);
    const index = harness.buildCellIndex(harness.mountSvg(document.createElement('div'), svg.svg));
    const validated = harness.validateConfig({
      version: 4,
      classes: {
        host: {
          match: { key: 'job' },
          rows: [
            { kind: 'value', query: 'host_cpu', label: 'CPU', unit: 'percentunit', decimals: 1 },
            { kind: 'updown', up: 'lan_tx', down: 'lan_rx', label: 'Traffic', unit: 'Mbits', decimals: 2 },
          ],
        },
      },
    });
    const series = (refId: string, values: number[]) => ({
      refId,
      length: values.length,
      fields: [
        { name: 'Time', type: FieldType.time, config: {}, values: values.map((_, i) => i * 60_000) },
        { name: 'Value', type: FieldType.number, config: {}, labels: { job: 'host-a' }, values },
      ],
    });
    const data = panelData([series('host_cpu', [0.1, 0.3]), series('lan_tx', [5, 7]), series('lan_rx', [1, 2])]);
    const bound = harness.bind({ index, validated, data, ctx });
    const context = { ...ctx, index };
    const uses = bound.uses.get('host')!;
    const value = harness.historyOf(
      'host',
      uses.find((u) => u.refId === 'host_cpu')!,
      bound,
      context
    );
    expect(value).toMatchObject({ kind: 'history', state: 'ready', title: 'CPU', text: '30.0%', domain: [0, 1] });
    expect(value?.config).toMatchObject({ unit: 'percentunit', decimals: 1 });
    const a2b = uses.find((u) => u.path.endsWith('.a2b'))!;
    const up = harness.historyOf('host', a2b, bound, context);
    expect(up).toMatchObject({ kind: 'history', state: 'ready', title: 'Traffic' });
    expect(up?.config).toMatchObject({ unit: 'Mbits', decimals: 2 });
    expect(up?.domain).toEqual(yDomain(up!.lines[0].values, { unit: 'Mbits' }));
  });

  it('keeps an empty v4 history empty', async () => {
    const { harness, index, validated, bound, data } = await pilot();
    const use = bound.uses.get('host')!.find((use) => use.refId === 'host_cpu')!;
    expect(harness.historyOf('host', use, bound, { ...ctx, index, validated, data })).toMatchObject({
      kind: 'history',
      state: 'empty',
      text: 'No data',
      lines: [],
    });
  });
});
