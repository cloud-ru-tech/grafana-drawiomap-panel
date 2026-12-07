import { isMap, isNode, isScalar, isSeq, type Document } from 'yaml';
import type { ReportEntry } from '../config/report';
import { readYaml, writeYaml } from '../config/yamlConfig';
import { isEmptyConfig } from '../config/starter';
import type { BindingConfig } from '../config/v4';
import { validateConfig } from '../config/validate';
import { parsePath } from '../config/yamlPath';
import { describeEntry, entryTarget } from './catalogue';
import { partsToText } from './types';

/** A marker of the code box with no Monaco types: `blocks` is true when the error stops the save. */
export interface Mark {
  blocks: boolean;
  message: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export type YamlEntry = Extract<ReportEntry, { kind: 'yaml' }>;

/**
 * One read of the text of a code box (the YAML option editor, the bindings editor): the text parses once here, and
 * the markers, the report entries, the draft and the JSON to store all come from that parse.
 */
export interface ConfigRead {
  /** The YAML tree, also a partial tree while the text has a parse error: the editor paths read it (`pathAt`). */
  doc: Document;
  /** The YAML parses: no syntax error, duplicate key, anchor, alias or value that JSON does not have. */
  ok: boolean;
  /** The value of the text; only when `ok`. The diagram of the bindings editor binds it as the draft. */
  value?: unknown;
  /**
   * The JSON to store; only when the YAML parses and the envelope is valid (spec 2.5). An item error does not stop
   * the save (spec 5.0). Test it with `'json' in read`.
   */
  json?: unknown;
  /** The markers: a YAML error on its line, a `validateConfig` entry at its path. */
  marks: Mark[];
  /** A `yaml` report entry for each syntax error, duplicate key, anchor and alias (spec 5.3 step 4). */
  yamlEntries: YamlEntry[];
  /** The text is an empty config: the starter notice shows. */
  empty: boolean;
}

/** The YAML text of a stored config; an empty text for none. */
export const toYaml = (value: unknown): string => (value === undefined || value === null ? '' : writeYaml(value));

/** The start offset of each line. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
    starts.push(i + 1);
  }
  return starts;
}

/**
 * A marker on the line of `from`, up to `to` or to the end of that line. An empty range marks the whole line. Lines
 * and columns start at 1.
 */
function mark(text: string, starts: number[], from: number, to: number, blocks: boolean, message: string): Mark {
  let line = starts.length;
  while (line > 1 && starts[line - 1] > from) {
    line--;
  }
  const lineStart = starts[line - 1];
  const lineEnd = line < starts.length ? starts[line] - 1 : text.length;
  const whole = to <= from;
  return {
    blocks,
    message,
    startLineNumber: line,
    startColumn: whole ? 1 : from - lineStart + 1,
    endLineNumber: line,
    endColumn: (whole ? lineEnd : Math.min(to, lineEnd)) - lineStart + 1,
  };
}

/**
 * The text range of a report path (`classes.lan.rows[2].query`, `overrides["sw.1"].match.key[1]`, see `yamlPath`).
 * When a part of the path is not in the document, the range of the last part that is in it is the result: a missing
 * field marks its parent key.
 */
export function rangeOf(doc: Document, path: string): [number, number] {
  let node: unknown = doc.contents;
  let range: [number, number] = isNode(node) && node.range ? [node.range[0], node.range[1]] : [0, 0];
  for (const part of parsePath(path)) {
    if (isMap(node)) {
      const pair = node.items.find((p) => isScalar(p.key) && String(p.key.value) === String(part));
      if (!pair || !isNode(pair.key) || !pair.key.range) {
        break;
      }
      range = [pair.key.range[0], pair.key.range[1]];
      node = pair.value;
    } else if (isSeq(node) && typeof part === 'number') {
      const item: unknown = node.items[part];
      if (!isNode(item) || !item.range) {
        break;
      }
      range = [item.range[0], item.range[1]];
      node = item;
    } else {
      break;
    }
  }
  return range;
}

/**
 * The marker text of a `validateConfig` entry: the short line and the details of the catalogue, as the problem list
 * and the Match report show them.
 */
function markerMessage(entry: ReportEntry, config: BindingConfig | null): string {
  const { summary, details } = describeEntry(entry, { config });
  return details.length ? `${summary}\n${partsToText(details)}` : summary;
}

/**
 * Parse the text once and validate it (spec 2.5). A text that does not parse gives a marker and a `yaml` entry for
 * each error, the partial tree, and no value. A text that parses gives its value and a marker for each
 * `validateConfig` entry; it gives the JSON to store unless the envelope is invalid.
 */
export function readConfigText(text: string): ConfigRead {
  const starts = lineStarts(text);
  const read = readYaml(text);
  if (!read.ok) {
    return {
      doc: read.doc,
      ok: false,
      marks: read.errors.map((e) => {
        const from = starts[Math.min(Math.max(e.line, 1), starts.length) - 1];
        return mark(text, starts, from, from, true, e.message);
      }),
      yamlEntries: read.errors.map((e) => ({ kind: 'yaml', line: e.line, message: e.message })),
      empty: false,
    };
  }
  const { parsed, report } = validateConfig(read.value);
  const blocks = parsed.config === null;
  const marks = report.map((entry) => {
    // A chain error marks the `extends` of its class; an entry with no path marks the start of the text.
    const [from, to] = rangeOf(read.doc, entryTarget(entry).path ?? '');
    return mark(text, starts, from, to, blocks, markerMessage(entry, parsed.config));
  });
  const result: ConfigRead = {
    doc: read.doc,
    ok: true,
    value: read.value,
    marks,
    yamlEntries: [],
    empty: isEmptyConfig(read.value),
  };
  if (!blocks) {
    result.json = read.value;
  }
  return result;
}
