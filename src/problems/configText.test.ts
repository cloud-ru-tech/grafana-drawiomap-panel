import { describe, expect, it } from 'vitest';
import { writeYaml } from '../config/yamlConfig';
import { readConfigText, rangeOf, toYaml } from './configText';

const lines = (...text: string[]) => [...text, ''].join('\n');
const VALID = lines('version: 4', 'classes:', '  node-up:', '    match: { key: job }', '    status: up');

describe('toYaml', () => {
  it('gives an empty text for no stored config', () => {
    expect(toYaml(undefined)).toBe('');
    expect(toYaml(null)).toBe('');
  });
  it('writes a stored config as the YAML of the editors', () => {
    const stored = { classes: { lan: { status: 'up' } }, version: 4 };
    expect(toYaml(stored)).toBe(writeYaml(stored));
    expect(toYaml(stored).startsWith('version: 4\n')).toBe(true);
  });
});

describe('rangeOf', () => {
  const text = lines(
    'classes:',
    '  lan:',
    '    rows:',
    '      - query: A',
    '      - query: B',
    'overrides:',
    '  "sw.1":',
    '    status: up'
  );
  const { doc } = readConfigText(text);
  const at = (path: string) => text.slice(...rangeOf(doc, path));

  it('gives the key of a map entry and the node of a list item', () => {
    expect(at('classes.lan')).toBe('lan');
    // a list item: the node, up to the end of its line
    expect(at('classes.lan.rows[1]')).toBe('query: B\n');
    expect(at('classes.lan.rows[1].query')).toBe('query');
  });
  it('reads a quoted key with a dot as one part', () => {
    expect(at('overrides["sw.1"].status')).toBe('status');
  });
  it('a part that is not in the text marks the last part that is: a missing field marks its parent key', () => {
    expect(at('classes.lan.match')).toBe('lan');
    expect(at('classes.wan.status')).toBe('classes');
    expect(at('classes.lan.rows[7].query')).toBe('rows');
  });
  it('an empty path gives the whole content, and an empty text the start', () => {
    expect(rangeOf(doc, '')[0]).toBe(0);
    expect(rangeOf(readConfigText('').doc, 'classes')).toEqual([0, 0]);
  });
});

describe('readConfigText', () => {
  it('a valid config gives its value, the JSON to store and no markers', () => {
    const read = readConfigText(VALID);
    const value = { version: 4, classes: { 'node-up': { match: { key: 'job' }, status: 'up' } } };
    expect(read.ok).toBe(true);
    expect(read.value).toEqual(value);
    expect(read.json).toBe(read.value);
    expect(read.marks).toEqual([]);
    expect(read.yamlEntries).toEqual([]);
    expect(read.empty).toBe(false);
  });

  it('an item error is a marker that does not block: the JSON is still stored (spec 5.0)', () => {
    const read = readConfigText(
      lines('version: 4', 'classes:', '  node-up:', '    match: { key: job }', '    colour: red')
    );
    expect(read.marks).toEqual([
      {
        blocks: false,
        message: expect.stringContaining('colour'),
        startLineNumber: 5,
        startColumn: 5,
        endLineNumber: 5,
        endColumn: 11,
      },
    ]);
    expect('json' in read).toBe(true);
    expect(read.json).toEqual({ version: 4, classes: { 'node-up': { match: { key: 'job' }, colour: 'red' } } });
  });

  it('a marker has the short line and the details of the catalogue', () => {
    const read = readConfigText(lines('classes: {}', 'version: 3'));
    expect(read.marks.map((m) => [m.startLineNumber, m.blocks, m.message])).toEqual([
      [
        2,
        true,
        'Config setting version is not valid\nInvalid literal value, expected 4. Correct `version` in the Bindings option.',
      ],
    ]);
  });

  it('an invalid envelope blocks: no JSON to store, but the value is the draft', () => {
    const read = readConfigText(lines('version: 4', 'classes: []'));
    expect(read.ok).toBe(true);
    expect(read.value).toEqual({ version: 4, classes: [] });
    expect('json' in read).toBe(false);
    expect(read.marks).toEqual([expect.objectContaining({ blocks: true, startLineNumber: 2 })]);
    expect(read.yamlEntries).toEqual([]);
  });

  it('a chain error marks the extends line of its class', () => {
    const read = readConfigText(lines('version: 4', 'classes:', '  a:', '    extends: b'));
    expect(read.marks).toEqual([expect.objectContaining({ blocks: false, startLineNumber: 4 })]);
    expect('json' in read).toBe(true);
  });

  it('a syntax error gives a blocking marker and a yaml entry on its line, the partial tree and no value', () => {
    const text = lines('classes:', '  lan:', '    status: [up', '  wan: 1');
    const read = readConfigText(text);
    expect(read.ok).toBe(false);
    expect('value' in read).toBe(false);
    expect('json' in read).toBe(false);
    expect(read.empty).toBe(false);
    expect(read.marks.length).toBeGreaterThan(0);
    expect(read.marks.every((m) => m.blocks)).toBe(true);
    // one entry for each marker, on the same line with the same text
    expect(read.yamlEntries).toEqual(
      read.marks.map((m) => ({ kind: 'yaml', line: m.startLineNumber, message: m.message }))
    );
    // the editor paths still read the partial tree
    expect(text.slice(...rangeOf(read.doc, 'classes.lan.status'))).toBe('status');
  });

  it('a duplicate key gives a yaml entry on its line (spec 5.3 step 4)', () => {
    const read = readConfigText('classes:\n  lan: {}\n  lan: {}\n');
    expect(read.yamlEntries).toEqual([{ kind: 'yaml', line: 3, message: expect.stringMatching(/unique/i) }]);
    expect(read.marks).toEqual([
      expect.objectContaining({ blocks: true, startLineNumber: 3, startColumn: 1, endLineNumber: 3 }),
    ]);
  });

  it('an anchor and an alias give yaml entries; there is no alias expansion', () => {
    const read = readConfigText('classes:\n  a: &base {status: up}\n  b: *base\n');
    expect(read.ok).toBe(false);
    expect(read.yamlEntries).toEqual([
      { kind: 'yaml', line: 2, message: 'YAML anchors are not allowed.' },
      { kind: 'yaml', line: 3, message: 'YAML aliases are not allowed.' },
    ]);
  });

  it('an empty text and an empty class map are an empty config; a version or a class is authored work', () => {
    expect(readConfigText('').empty).toBe(true);
    expect(readConfigText('# a note only\n').empty).toBe(true);
    expect(readConfigText('classes: {}\n').empty).toBe(true);
    expect(readConfigText(lines('version: 4', 'classes: {}')).empty).toBe(false);
    expect(readConfigText(VALID).empty).toBe(false);
  });

  it('the tree, the value and the markers are of the same text: one parse serves all of them', () => {
    const read = readConfigText(VALID);
    // the tree gives the value again, so the value is not from another parse of another text
    expect(read.doc.toJS()).toEqual(read.value);
    expect(VALID.slice(...rangeOf(read.doc, 'classes["node-up"].status'))).toBe('status');
  });
});
