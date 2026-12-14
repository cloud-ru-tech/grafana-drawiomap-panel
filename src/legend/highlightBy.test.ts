import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { edgeEnds } from '../binding/edgeEnds';
import { buildCellIndex } from '../render/svgStage';
import type { CellIndex } from '../types';
import {
  buildHighlightGroups,
  canonicalEntry,
  highlightEntries,
  findHighlightValue,
  highlightLit,
  parseHighlightEntry,
} from './highlightBy';

/** A cell index from the groups of a test svg (buildCellIndex: the contract, the parts and the owners). */
function indexOf(groups: string): CellIndex {
  const host = document.createElement('div');
  host.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg">${groups}</svg>`;
  return buildCellIndex(host.querySelector('svg')!);
}
const attrs = (a: Record<string, string>) =>
  Object.entries(a)
    .map(([k, v]) => ` data-meta-${k}="${v}"`)
    .join('');
const vertex = (id: string, a: Record<string, string> = {}) => `<g data-cell-id="${id}"${attrs(a)}><rect/></g>`;
const edge = (id: string, a: Record<string, string> = {}) =>
  `<g data-cell-id="${id}"${attrs(a)}><path d="M0 0 L10 0" fill="none" pointer-events="stroke"/></g>`;
const node = (key: string, a: Record<string, string> = {}) =>
  vertex(`pg-node~${key}`, { 'pg-kind': 'node', 'pg-id': key, ...a });
const port = (key: string, name: string, a: Record<string, string> = {}) =>
  vertex(`pg-port~${key}~${name}~1`, {
    'pg-kind': 'port',
    'pg-id': `${key}:${name}`,
    'pg-node': key,
    'pg-port': name,
    ...a,
  });
const link = (from: string, to: string, a: Record<string, string> = {}) =>
  edge(`pg-link~${from}->${to}`, { 'pg-kind': 'link', 'pg-id': `${from}->${to}`, 'pg-from': from, 'pg-to': to, ...a });

/** The portograph demo shape: a root with pg-schema, nodes with parts and ports, links with label cells. */
const portograph = indexOf(
  [
    // the root cell carries a diagram meta: it is a canvas cell and gives no value
    `<g data-cell-id="0" data-meta-pg-schema="1" data-meta-site="demo-lab"></g>`,
    node('sw-a1', { site: 'site-01', room: 'room-01', rack: 'rack-14', role: 'leaf' }),
    vertex('pg-icon~sw-a1', { 'pg-kind': 'node-icon', 'pg-of': 'sw-a1' }),
    vertex('pg-nodeDescription~sw-a1'),
    port('sw-a1', 'p1'),
    port('sw-a1', 'p2'),
    node('sw-b1', { site: 'site-01', room: 'room-02', rack: 'rack-14', role: 'leaf' }),
    port('sw-b1', 'p1'),
    node('rtr-a', { site: 'site-01', room: 'room-01', rack: 'rack-03', role: 'router' }),
    port('rtr-a', 'eth1'),
    // a node with no room: the scoped value still has its own choice
    node('hv-a', { site: 'site-01', rack: 'rack-14', role: 'hypervisor' }),
    port('hv-a', 'eth0'),
    // a node with no attribute at all
    node('isp-a'),
    link('sw-a1:p1', 'rtr-a:eth1'),
    vertex('pg-linkLabel~sw-a1:p1->rtr-a:eth1'),
    link('sw-a1:p2', 'hv-a:eth0'),
    link('sw-b1:p1', 'isp-a'),
    // a link and a port that carry the attribute themselves
    link('rtr-a:eth1', 'isp-a', { role: 'uplink' }),
    port('isp-a', 'ont', { role: 'uplink' }),
    // an untagged link that ends on the tagged port
    node('cpe-a'),
    link('cpe-a', 'isp-a:ont'),
  ].join('')
);
const portographEnds = edgeEnds(undefined, portograph);

const groupsOf = (index: CellIndex, entries: string[]) =>
  buildHighlightGroups(index, entries).map((g) => ({
    entry: g.entry,
    values: g.values.map((v) => ({ label: v.label, cells: v.cells })),
  }));

describe('parseHighlightEntry', () => {
  it('reads an attribute name and a scoped path in the canonical form: trimmed, lower case', () => {
    expect(parseHighlightEntry(' Rack ')).toEqual({ text: 'rack', path: ['rack'] });
    expect(parseHighlightEntry('Site / room/ RACK')).toEqual({
      text: 'site/room/rack',
      path: ['site', 'room', 'rack'],
    });
    expect(canonicalEntry(' Site / Rack ')).toBe('site/rack');
  });
  it.each(['', 'site//rack', '/rack', 'rack/', '1rack', 'ra ck', 'pg-kind', 'site/label', 'id', '__proto__'])(
    'refuses %j',
    (raw) => {
      expect(parseHighlightEntry(raw)).toBeNull();
    }
  );
});

describe('buildHighlightGroups', () => {
  it('gives the values of each entry present in the diagram, in the order of the entries', () => {
    expect(groupsOf(portograph, ['role', 'room'])).toEqual([
      {
        entry: 'role',
        values: [
          { label: 'hypervisor', cells: ['pg-node~hv-a'] },
          { label: 'leaf', cells: ['pg-node~sw-a1', 'pg-node~sw-b1'] },
          { label: 'router', cells: ['pg-node~rtr-a'] },
          { label: 'uplink', cells: ['pg-link~rtr-a:eth1->isp-a', 'pg-port~isp-a~ont~1'] },
        ],
      },
      {
        entry: 'room',
        values: [
          { label: 'room-01', cells: ['pg-node~sw-a1', 'pg-node~rtr-a'] },
          { label: 'room-02', cells: ['pg-node~sw-b1'] },
        ],
      },
    ]);
  });

  it('without parents, a repeated name is one value', () => {
    expect(groupsOf(portograph, ['rack'])[0].values).toEqual([
      { label: 'rack-03', cells: ['pg-node~rtr-a'] },
      { label: 'rack-14', cells: ['pg-node~sw-a1', 'pg-node~sw-b1', 'pg-node~hv-a'] },
    ]);
  });

  it('a scoped path splits a repeated name by its parents, and labels it with them; a missing parent is its own value', () => {
    const [group] = buildHighlightGroups(portograph, ['site/room/rack']);
    expect(group.entry).toBe('site/room/rack');
    expect(group.values.map((v) => ({ label: v.label, cells: v.cells }))).toEqual([
      { label: 'rack-03', cells: ['pg-node~rtr-a'] },
      { label: 'rack-14 · site-01 / (no room)', cells: ['pg-node~hv-a'] },
      { label: 'rack-14 · site-01 / room-01', cells: ['pg-node~sw-a1'] },
      { label: 'rack-14 · site-01 / room-02', cells: ['pg-node~sw-b1'] },
    ]);
    // each value has its own key; the key does not depend on the order of the cells
    expect(new Set(group.values.map((v) => v.key)).size).toBe(4);
    const again = buildHighlightGroups(portograph, ['site/room/rack'])[0];
    expect(again.values.map((v) => v.key)).toEqual(group.values.map((v) => v.key));
  });

  it('a missing parent and an empty parent are one value, apart from a parent with the text "–"', () => {
    const index = indexOf(
      [
        `<g data-cell-id="0" data-meta-pg-schema="1"></g>`,
        node('a', { room: '–', rack: 'r1' }),
        node('b', { rack: 'r1' }),
        node('c', { room: '', rack: 'r1' }),
      ].join('')
    );
    const [group] = buildHighlightGroups(index, ['room/rack']);
    expect(group.values.map((v) => [v.label, v.cells])).toEqual([
      ['r1 · –', ['pg-node~a']],
      ['r1 · (no room)', ['pg-node~b', 'pg-node~c']],
    ]);
  });

  it('an entry with no values, an invalid entry and a repeated entry give no group', () => {
    expect(groupsOf(portograph, ['location', 'pg-kind', 'site//rack', 'Role', 'role']).map((g) => g.entry)).toEqual([
      'role',
    ]);
    expect(buildHighlightGroups(portograph, [])).toEqual([]);
  });

  it('skips the canvas cells: the root and the layers of a diagram carry no value', () => {
    expect(groupsOf(portograph, ['site'])[0].values).toEqual([
      { label: 'site-01', cells: ['pg-node~sw-a1', 'pg-node~sw-b1', 'pg-node~rtr-a', 'pg-node~hv-a'] },
    ]);
  });

  it('an empty value is no value', () => {
    const index = indexOf(`<g data-cell-id="0" data-meta-pg-schema="1"></g>${node('a', { rack: '' })}`);
    expect(buildHighlightGroups(index, ['rack'])).toEqual([]);
  });

  it('findHighlightValue finds a value by its entry and key, and nothing for a key that is gone', () => {
    const groups = buildHighlightGroups(portograph, ['site/room/rack']);
    const value = groups[0].values[2];
    expect(findHighlightValue(groups, { entry: 'site/room/rack', key: value.key })).toBe(value);
    expect(findHighlightValue(groups, { entry: 'rack', key: value.key })).toBeUndefined();
    expect(findHighlightValue(groups, { entry: 'site/room/rack', key: '["x"]' })).toBeUndefined();
  });
});

describe('highlightLit', () => {
  const value = (entry: string, label: string) =>
    buildHighlightGroups(portograph, [entry])[0].values.find((v) => v.label === label)!;

  it('lights the matching nodes, their ports, the links with an end on them; the far end and its ports stay out', () => {
    const lit = highlightLit(value('site/room/rack', 'rack-14 · site-01 / room-01'), portographEnds);
    expect(lit.sort()).toEqual(
      [
        'pg-node~sw-a1',
        'pg-port~sw-a1~p1~1',
        'pg-port~sw-a1~p2~1',
        'pg-link~sw-a1:p1->rtr-a:eth1',
        'pg-link~sw-a1:p2->hv-a:eth0',
      ].sort()
    );
  });

  it('a link or a port that carries the attribute lights as itself, and a link on the matching port lights too', () => {
    const lit = highlightLit(value('role', 'uplink'), portographEnds);
    // the untagged link cpe-a -> isp-a:ont lights from its port end; its far end cpe-a dims
    expect(lit.sort()).toEqual(['pg-link~cpe-a->isp-a:ont', 'pg-link~rtr-a:eth1->isp-a', 'pg-port~isp-a~ont~1'].sort());
  });

  it('a link to a node without a port lights from the node end', () => {
    const lit = highlightLit(value('room', 'room-02'), portographEnds);
    expect(lit.sort()).toEqual(['pg-node~sw-b1', 'pg-port~sw-b1~p1~1', 'pg-link~sw-b1:p1->isp-a'].sort());
  });

  it('works on a plain draw.io diagram: the ends come from source and target of the XML, a container lights its children', () => {
    const index = indexOf(
      [
        `<g data-cell-id="0" data-meta-rack="rack-1"></g>`,
        `<g data-cell-id="1"></g>`,
        vertex('rack-frame', { rack: 'rack-9' }),
        vertex('srv-1'),
        vertex('srv-2', { rack: 'rack-1' }),
        vertex('srv-3'),
        edge('e1'),
        edge('e2'),
        vertex('e1-label'),
      ].join('')
    );
    const xml =
      `<mxfile><diagram id="p" name="P"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>` +
      `<mxCell id="rack-frame" vertex="1" parent="1"/>` +
      `<mxCell id="srv-1" vertex="1" parent="rack-frame"/>` +
      `<mxCell id="srv-2" vertex="1" parent="1"/>` +
      `<mxCell id="srv-3" vertex="1" parent="1"/>` +
      `<mxCell id="e1" edge="1" parent="1" source="srv-1" target="srv-3"/>` +
      `<mxCell id="e2" edge="1" parent="1" source="srv-2" target="srv-3"/>` +
      `<mxCell id="e1-label" vertex="1" connectable="0" parent="e1"/>` +
      `</root></mxGraphModel></diagram></mxfile>`;
    const ends = edgeEnds(xml, index);
    const groups = buildHighlightGroups(index, ['rack']);
    // the root "0" carries rack-1 too, and gives nothing: it is a canvas cell
    expect(groups[0].values.map((v) => [v.label, v.cells])).toEqual([
      ['rack-1', ['srv-2']],
      ['rack-9', ['rack-frame']],
    ]);
    // e1 has an end inside the frame; its label is a child of e1 in the XML; srv-3 at the far end dims
    expect(highlightLit(groups[0].values[1], ends).sort()).toEqual(['e1', 'e1-label', 'rack-frame', 'srv-1']);
    expect(highlightLit(groups[0].values[0], ends).sort()).toEqual(['e2', 'srv-2']);
  });

  it('a loop of parents in the input ends the walk', () => {
    const value = { key: '["x"]', label: 'x', cells: ['n'] };
    const parents = new Map([
      ['a', 'b'],
      ['b', 'a'],
      ['p', 'n'],
    ]);
    const ends = new Map([['e', { source: 'a', target: 'p' }]]);
    expect(highlightLit(value, { ends, parents }).sort()).toEqual(['e', 'n', 'p']);
  });
});

describe('highlightEntries', () => {
  it('reads an array of strings, and any other saved value as no entries', () => {
    expect(highlightEntries(['rack', 'site/rack'])).toEqual(['rack', 'site/rack']);
    for (const saved of [undefined, null, 'rack', { rack: 1 }, ['rack', 3]]) {
      expect(highlightEntries(saved)).toEqual([]);
    }
  });
});

describe('the synthetic L1 demo inventory', () => {
  const read = (name: string) => readFileSync(resolve(__dirname, '..', '..', 'fixtures', 'demo', name), 'utf8');
  const host = document.createElement('div');
  host.innerHTML = read('svg/demo-l1.svg');
  const index = buildCellIndex(host.querySelector('svg')!);
  const ends = edgeEnds(read('demo-l1.drawio'), index);

  it('tells the two rack-14 apart by site and room', () => {
    const [group] = buildHighlightGroups(index, ['site/room/rack']);
    expect(group.values.map((v) => [v.label, v.cells])).toEqual([
      ['rack-14 · site-01 / room-01', ['pg-node~rtr-a', 'pg-node~sw-a1']],
      ['rack-14 · site-02 / room-02', ['pg-node~rtr-b', 'pg-node~sw-b']],
      ['rack-15', ['pg-node~hv-a']],
      ['rack-20 · site-02 / (no room)', ['pg-node~hv-b2']],
      ['rack-20 · site-02 / room-02', ['pg-node~hv-b']],
    ]);
  });

  it('lights the ports, the links and the link labels of a rack, and not the far end', () => {
    const [group] = buildHighlightGroups(index, ['site/room/rack']);
    const lit = new Set(highlightLit(group.values[1], ends));
    expect(lit.has('pg-port~sw-b~ether5~1')).toBe(true);
    expect([...lit].filter((id) => id.startsWith('pg-link~')).length).toBe(6);
    expect(lit.has('pg-node~hv-b2')).toBe(false);
    expect(lit.has('pg-node~isp-b')).toBe(false);
    // a link label of its own cell is a part of its link (ownerId): highlightCells lights it with the link
    const siteA = new Set(highlightLit(group.values[0], ends));
    const wan = index.get('pg-linkLabel~wan-a')!.ownerId!;
    expect(siteA.has(wan)).toBe(true);
    expect(siteA.has('pg-node~isp-a')).toBe(false);
  });
});

describe('a plain draw.io group (style=group) carries a value', () => {
  const read = (...path: string[]) => readFileSync(resolve(__dirname, '..', '..', 'fixtures', ...path), 'utf8');
  const host = document.createElement('div');
  // the group cell `grp` draws nothing of its own: it holds node-c, node-d and edge-cd
  host.innerHTML = read('demo', 'svg', 'hand-drawn.svg').replace(
    'data-cell-id="grp"',
    'data-cell-id="grp" data-meta-rack="rack-9"'
  );
  const index = buildCellIndex(host.querySelector('svg')!);
  const ends = edgeEnds(read('hand', 'hand-drawn.drawio'), index);

  it('gives a value, and lights the cells in the group', () => {
    const groups = buildHighlightGroups(index, ['rack']);
    expect(groups.map((g) => g.values.map((v) => [v.label, v.cells]))).toEqual([[['rack-9', ['grp']]]]);
    const lit = highlightLit(groups[0].values[0], ends);
    expect(lit).toEqual(expect.arrayContaining(['grp', 'node-c', 'node-d', 'edge-cd']));
  });

  it('the root cell and the layer cell still give no value', () => {
    host.querySelector('[data-cell-id="1"]')!.setAttribute('data-meta-rack', 'rack-0');
    host.querySelector('[data-cell-id="0"]')!.setAttribute('data-meta-rack', 'rack-x');
    const again = buildCellIndex(host.querySelector('svg')!);
    expect(buildHighlightGroups(again, ['rack'])[0].values.map((v) => v.label)).toEqual(['rack-9']);
  });
});
