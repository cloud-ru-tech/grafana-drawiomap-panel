import { describe, expect, it } from 'vitest';
import {
  checkTemplate,
  formatBareVariables,
  resolveLink,
  resolveTemplate,
  scanPlaceholders,
  shield,
  unshield,
  type TemplateScope,
} from './template';

const attrs = (o: Record<string, string>) => (n: string) => o[n];

describe('scanPlaceholders', () => {
  it('splits a text into literal parts and classified placeholders, in order', () => {
    expect(scanPlaceholders('a$b${key}${from.port}${x:csv}${value}${labels.ssid}${}${open')).toEqual([
      'a$b',
      { placeholder: { kind: 'attr', name: 'key' }, source: '${key}' },
      { placeholder: { kind: 'from', name: 'port' }, source: '${from.port}' },
      { placeholder: { kind: 'variable' }, source: '${x:csv}' },
      { placeholder: { kind: 'value' }, source: '${value}' },
      { placeholder: { kind: 'labels', name: 'ssid' }, source: '${labels.ssid}' },
      { placeholder: { kind: 'bad' }, source: '${}' },
      { placeholder: { kind: 'bad' }, source: '${open' },
    ]);
    expect(scanPlaceholders('')).toEqual(['']);
  });
});

const scope: TemplateScope = {
  attr: attrs({ id: 'c1', key: 'sw-a', 'path-role': 'uplink', label: 'Switch A', cellTitle: 'T', percent: '7' }),
  from: attrs({ key: 'rtr-a', port: 'wan1' }),
  to: attrs({ key: 'sw-a', port: 'ge0' }),
  labels: { job: 'node', instance: 'sw-a:9100' },
  value: '41 Mb/s',
};

const BAD_DOLLAR = 'Write ${attr} for a cell attribute, or $var / ${var:format} for a dashboard variable.';
const METADATA_VAR = 'A metadata text cannot read a dashboard variable.';

describe('resolveTemplate', () => {
  it('substitutes the cell attributes, the edge ends, the labels and the value', () => {
    const r = resolveTemplate('${id} ${key} ${from.key}:${from.port} ${to.port} ${labels.job} ${value}', scope);
    expect(r).toEqual({ text: 'c1 sw-a rtr-a:wan1 ge0 node 41 Mb/s', missing: [], unresolved: [] });
  });

  it('reads a name with "-" as an attribute', () => {
    expect(resolveTemplate('${path-role}', scope).text).toBe('uplink');
  });

  it('reads ${label} as the attribute label', () => {
    expect(resolveTemplate('${label}', scope).text).toBe('Switch A');
  });

  it('reads the dropped v3 roots as attributes (A5)', () => {
    const r = resolveTemplate('${cell.key} ${cellTitle} ${percent}', scope);
    expect(r.text).toBe('${cell.key} T 7');
    expect(r.missing).toEqual(['cell.key']);
  });

  it('gives a missing attribute in missing and keeps the placeholder', () => {
    const r = resolveTemplate('/d/x?p=${port}&q=${from.nope}', scope);
    expect(r.text).toBe('/d/x?p=${port}&q=${from.nope}');
    expect(r.missing).toEqual(['port', 'from.nope']);
    expect(r.unresolved).toEqual([]);
  });

  it('gives a missing edge end as a missing from. or to. attribute', () => {
    const r = resolveTemplate('${from.key} ${to.key}', { attr: attrs({}) });
    expect(r.missing).toEqual(['from.key', 'to.key']);
  });

  it('counts an empty attribute value as present', () => {
    const r = resolveTemplate('[${port}]', { attr: attrs({ port: '' }) });
    expect(r).toEqual({ text: '[]', missing: [], unresolved: [] });
  });

  it('reads ${__url_time_range} as a missing attribute (A5)', () => {
    const r = resolveTemplate('/d/x?${__url_time_range}', scope);
    expect(r.missing).toEqual(['__url_time_range']);
  });

  it('gives ${labels.x} and ${value} with no single status series in unresolved (template-unresolved)', () => {
    const r = resolveTemplate('${labels.job} ${value}', { attr: attrs({}) });
    expect(r.unresolved).toEqual(['labels.job', 'value']);
    expect(r.missing).toEqual([]);
    expect(r.text).toBe('${labels.job} ${value}');
  });

  it('gives an absent label of the one status series as an empty string, as PromQL does', () => {
    expect(resolveTemplate('[${labels.site}]', scope).text).toBe('[]');
  });

  it('reads no label from the prototype of the labels object', () => {
    expect(resolveTemplate('[${labels.constructor}][${labels.toString}]', scope).text).toBe('[][]');
    const own: TemplateScope = { attr: attrs({}), labels: { constructor: 'a', toString: 'b' } };
    expect(resolveTemplate('${labels.constructor} ${labels.toString}', own).text).toBe('a b');
  });

  it('leaves the dashboard variable forms and the bad ${ forms as they are', () => {
    const t = '$job $__url_time_range ${job:csv} ${__from:date:iso} ${job.x:csv} ${} ${a b';
    expect(resolveTemplate(t, scope)).toEqual({ text: t, missing: [], unresolved: [] });
  });

  it('applies encode to the substituted values only', () => {
    const r = resolveTemplate('/d/x?a=${key}&b=$job', { attr: attrs({ key: 'a&b c' }) }, encodeURIComponent);
    expect(r.text).toBe('/d/x?a=a%26b%20c&b=$job');
  });

  it('does not read a placeholder in a substituted value', () => {
    const r = resolveTemplate('${key}', { attr: attrs({ key: '${port}', port: 'x' }) }, shield);
    expect(r.text).toBe(shield('${port}'));
    expect(r.missing).toEqual([]);
  });

  it('unshield removes the marks of shield and gives back the value', () => {
    expect(unshield(shield('$job [[x]]'))).toBe('$job [[x]]');
  });
});

describe('checkTemplate', () => {
  it('accepts the scope placeholders and the dashboard variable forms in a URL', () => {
    const url = '/d/x?a=${key}&b=${from.port}&c=$job&${__url_time_range:raw}&${job:queryparam}&d=${job:csv}';
    expect(checkTemplate(url, 'url')).toEqual([]);
    expect(checkTemplate('$__url_time_range ${labels.job} ${value} ${__from:date:iso}', 'url')).toEqual([]);
  });

  it('accepts ${name:format} in a title', () => {
    expect(checkTemplate('Open ${job:csv}', 'title')).toEqual([]);
  });

  it('gives a schema message for ${name:format} in a metadata text', () => {
    expect(checkTemplate('host ${job:csv}', 'metadata')).toEqual([{ message: METADATA_VAR }]);
    expect(checkTemplate('host ${key} $job', 'metadata')).toEqual([]);
  });

  it('gives a schema message for a ${ that starts no known form', () => {
    for (const place of ['url', 'title', 'metadata'] as const) {
      expect(checkTemplate('/d/x?a=${job.x:csv}', place)).toEqual([{ message: BAD_DOLLAR }]);
      expect(checkTemplate('/d/x?a=${}', place)).toEqual([{ message: BAD_DOLLAR }]);
    }
    expect(checkTemplate('${a b}', 'url')).toEqual([{ message: BAD_DOLLAR }]);
    expect(checkTemplate('${key', 'url')).toEqual([{ message: BAD_DOLLAR }]);
    expect(checkTemplate('${path-role:csv}', 'url')).toEqual([{ message: BAD_DOLLAR }]);
    expect(checkTemplate('${job:}', 'url')).toEqual([{ message: BAD_DOLLAR }]);
  });

  it('gives one message per bad placeholder', () => {
    expect(checkTemplate('${} ${job:csv} ${}', 'metadata')).toHaveLength(3);
  });

  it('lets a $ that starts no ${ pass as text', () => {
    expect(checkTemplate('cost $5 $ $$', 'metadata')).toEqual([]);
  });
});

describe('formatBareVariables', () => {
  it('gives a bare ordinary dashboard variable the format percentencode', () => {
    expect(formatBareVariables('/d/host?var-job=$job&var-x=$job_2')).toBe(
      '/d/host?var-job=${job:percentencode}&var-x=${job_2:percentencode}'
    );
  });

  it('keeps a Grafana global variable and an explicit format as they are', () => {
    const url = '/d/host?$__url_time_range&${job:queryparam}&a=${job:csv}&b=${key}&c=$__from';
    expect(formatBareVariables(url)).toBe(url);
  });

  it('gives the old form [[name]] the format percentencode and keeps [[__name]] and [[name:format]]', () => {
    expect(formatBareVariables('/d/x?a=[[job]]&[[__url_time_range]]&b=[[job:csv]]')).toBe(
      '/d/x?a=${job:percentencode}&[[__url_time_range]]&b=[[job:csv]]'
    );
  });

  it('reads a bare name as replaceVariables does, also with a digit first', () => {
    expect(formatBareVariables('/d/x?a=$1x&b=$_y&c=$5')).toBe(
      '/d/x?a=${1x:percentencode}&b=${_y:percentencode}&c=${5:percentencode}'
    );
  });

  it('keeps a complete ${name:format} as it is, also with a $ in the format', () => {
    expect(formatBareVariables('/d/x?t=${__from:date:YYYY[$USD]MM}&j=$job')).toBe(
      '/d/x?t=${__from:date:YYYY[$USD]MM}&j=${job:percentencode}'
    );
  });

  it('does not change a shielded $', () => {
    expect(formatBareVariables(`/d/x?a=${shield('$job')}`)).toBe(`/d/x?a=${shield('$job')}`);
  });
});

describe('resolveLink', () => {
  const same = (s: string) => s;

  it('gives the URL and no diagnostics from one substitution: each attribute is read once', () => {
    const reads: string[] = [];
    const scope: TemplateScope = {
      attr: (n) => {
        reads.push(n);
        return n === 'key' ? 'a b&c' : undefined;
      },
    };
    expect(resolveLink('/d/x?host=${key}&job=$job', 'url', scope, same)).toEqual({
      text: '/d/x?host=a%20b%26c&job=${job:percentencode}',
      missing: [],
      unresolved: [],
    });
    expect(reads).toEqual(['key']);
  });

  it('gives a title with no encoding and no format step', () => {
    expect(resolveLink('Open ${key} on $site', 'title', { attr: attrs({ key: 'a b&c' }) }, same)).toEqual({
      text: 'Open a b&c on $site',
      missing: [],
      unresolved: [],
    });
  });

  it('gives no text and names what the cell cannot fill', () => {
    const scope: TemplateScope = { attr: attrs({ key: 'a' }), from: () => undefined };
    expect(resolveLink('/d/${key}/${site}/${from.port}/${labels.zone}/${value}', 'url', scope, same)).toEqual({
      text: null,
      missing: ['site', 'from.port'],
      unresolved: ['labels.zone', 'value'],
    });
  });

  it('keeps the diagnostics of a text with a schema error, and gives no text', () => {
    expect(resolveLink('/d/${site}/${', 'url', { attr: attrs({}) }, same)).toEqual({
      text: null,
      missing: ['site'],
      unresolved: [],
    });
    expect(resolveLink('/d/${key}/${', 'url', { attr: attrs({ key: 'a' }) }, same).text).toBeNull();
  });

  it('checks the URL after replaceVariables: a value of a dashboard variable cannot give another scheme', () => {
    const replace = (s: string) => s.replace('${scheme:percentencode}', 'javascript:alert(1)');
    expect(resolveLink('$scheme', 'url', { attr: attrs({}) }, replace)).toEqual({
      text: null,
      missing: [],
      unresolved: [],
    });
    expect(resolveLink('javascript:${key}', 'url', { attr: attrs({ key: 'x' }) }, same).text).toBeNull();
    // a title is text: no URL check
    expect(resolveLink('javascript:${key}', 'title', { attr: attrs({ key: 'x' }) }, same).text).toBe('javascript:x');
  });

  it('shields a cell value from replaceVariables, in a URL and in a title', () => {
    const seen: string[] = [];
    const replace = (s: string) => {
      seen.push(s);
      return s.replace(/\$job/g, 'LEAK');
    };
    const scope: TemplateScope = { attr: attrs({ key: '$job' }) };
    expect(resolveLink('/d/x?a=${key}', 'url', scope, replace).text).toBe('/d/x?a=%24job');
    expect(resolveLink('Open ${key}', 'title', scope, replace).text).toBe('Open $job');
    expect(seen).toHaveLength(2);
  });
});
