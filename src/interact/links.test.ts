import { describe, expect, it, vi } from 'vitest';
import { shield, type TemplateScope } from '../binding/template';
import { defaultUrlTitle, resolveTitle, resolveUrl } from './links';

describe('defaultUrlTitle', () => {
  it('names Grafana dashboard paths "Open dashboard", other urls "Open <card title>"', () => {
    for (const u of [
      '/d/abc',
      '/d/abc/slug?var-x=1',
      '/grafana/d/abc/slug',
      'd/abc',
      'https://g.example/d/abc#p',
      '//g.example/sub/d/abc',
    ]) {
      expect(defaultUrlTitle(u, 'Host')).toBe('Open dashboard');
    }
    for (const u of [
      '/d/',
      '/dashboards',
      '/explore?x=/d/abc',
      'https://d/x',
      'https://example.com/docs/d',
      '/x#/d/a',
    ]) {
      expect(defaultUrlTitle(u, 'Host')).toBe('Open Host');
    }
  });
});

const attrs = (o: Record<string, string>) => (n: string) => o[n];
const cell = (o: Record<string, string>): TemplateScope => ({ attr: attrs(o) });

/** A replaceVariables that gives back its input, so that a test can read the text that reaches Grafana. */
const echo = () => vi.fn((s: string) => s);

/**
 * A small model of the Grafana formats (scenes formatRegistry), for a multi-value variable job = [a, b] and a
 * single-value site. percentencode gives a multi value as an encoded glob {a,b}.
 */
const VARIABLES: Record<string, string[]> = { job: ['a', 'b'], site: ['a&var-site=b#x'] };
function grafana(s: string): string {
  return s
    .replace(/\$__url_time_range/g, 'from=1&to=2')
    .replace(/\$\{(\w+):(\w+)\}/g, (whole, name: string, format: string) => {
      const v = VARIABLES[name];
      if (!v) {
        return whole;
      }
      switch (format) {
        case 'percentencode':
          return encodeURIComponent(v.length > 1 ? `{${v.join(',')}}` : v[0]);
        case 'queryparam':
          return v.map((x) => `var-${name}=${encodeURIComponent(x)}`).join('&');
        case 'csv':
          return v.join(',');
        default:
          return whole;
      }
    });
}

describe('resolveUrl', () => {
  it('gives a bare $job the format percentencode and keeps the other dashboard forms', () => {
    const spy = echo();
    const url = '/d/host?var-job=$job&$__url_time_range&${job:queryparam}&x=${job:csv}';
    expect(resolveUrl(url, cell({}), spy)).toBe(
      '/d/host?var-job=${job:percentencode}&$__url_time_range&${job:queryparam}&x=${job:csv}'
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe(
      '/d/host?var-job=${job:percentencode}&$__url_time_range&${job:queryparam}&x=${job:csv}'
    );
  });

  it('substitutes ${job} from the cell and leaves ${job:queryparam} to Grafana', () => {
    const spy = echo();
    resolveUrl('/d/host?var-node=${job}&${job:queryparam}', cell({ job: 'cell-a' }), spy);
    expect(spy.mock.calls[0][0]).toBe(`/d/host?var-node=${shield('cell-a')}&\${job:queryparam}`);
  });

  it('keeps a value of a dashboard variable from changing the query structure', () => {
    expect(resolveUrl('/d/host?var-site=$site', cell({}), grafana)).toBe('/d/host?var-site=a%26var-site%3Db%23x');
    expect(resolveUrl('/d/host?var-job=$job', cell({}), grafana)).toBe('/d/host?var-job=%7Ba%2Cb%7D');
    expect(resolveUrl('/d/host?var-site=[[site]]', cell({}), grafana)).toBe('/d/host?var-site=a%26var-site%3Db%23x');
    expect(resolveUrl('/d/host?${job:queryparam}&$__url_time_range', cell({}), grafana)).toBe(
      '/d/host?var-job=a&var-job=b&from=1&to=2'
    );
  });

  it('encodes a cell value, so that a $ and a ${site:csv} in it reach Grafana as text', () => {
    const spy = echo();
    const out = resolveUrl('/d/x?k=${key}', cell({ key: 'a$b ${site:csv}' }), spy);
    const sent = spy.mock.calls[0][0];
    expect(sent).not.toContain('$');
    expect(sent).not.toContain('${site');
    expect(out).toBe(`/d/x?k=${encodeURIComponent('a$b ${site:csv}')}`);
    expect(resolveUrl('/d/x?k=${key}', cell({ key: '${site:csv}' }), grafana)).toBe('/d/x?k=%24%7Bsite%3Acsv%7D');
  });

  it('does not let a $ before a placeholder join the cell value into a dashboard variable', () => {
    const spy = echo();
    expect(resolveUrl('/d/x?a=$${key}', cell({ key: 'site' }), spy)).toBe('/d/x?a=$site');
    expect(spy.mock.calls[0][0]).toBe(`/d/x?a=$${shield('site')}`);
    expect(resolveUrl('/d/x?a=$${job:csv}', cell({}), grafana)).toBe('/d/x?a=$a,b');
  });

  it('does not let the text around a placeholder join the cell value into a dashboard variable', () => {
    const spy = echo();
    // $si stays the variable si: the cell value te does not join it into $site
    expect(resolveUrl('/d/x?v=[[${key}]]&w=$si${key}', cell({ key: 'te' }), spy)).toBe(
      '/d/x?v=[[te]]&w=${si:percentencode}te'
    );
    expect(spy.mock.calls[0][0]).toBe(`/d/x?v=[[${shield('te')}]]&w=\${si:percentencode}${shield('te')}`);
    expect(resolveUrl('/d/x?v=[[${key}]]', cell({ key: 'site' }), grafana)).toBe('/d/x?v=[[site]]');
  });

  it('keeps the old form [[name]] of the URL template a dashboard variable', () => {
    expect(resolveUrl('/d/x?k=${key}&v=[[site]]', cell({ key: 'a' }), grafana)).toBe('/d/x?k=a&v=a%26var-site%3Db%23x');
  });

  it('encodes the edge ends, the labels and the value', () => {
    const scope: TemplateScope = {
      attr: attrs({}),
      from: attrs({ key: 'a b' }),
      labels: { job: 'x&y' },
      value: '1 %',
    };
    expect(resolveUrl('/d/x?f=${from.key}&j=${labels.job}&v=${value}', scope, echo())).toBe(
      '/d/x?f=a%20b&j=x%26y&v=1%20%25'
    );
  });

  it('gives null for a missing attribute, also when a dashboard variable has the name', () => {
    expect(resolveUrl('/d/x?p=${port}', cell({}), grafana)).toBeNull();
    expect(resolveUrl('/d/x?j=${job}', cell({}), grafana)).toBeNull();
  });

  it('gives null for ${__url_time_range}: it is a cell attribute', () => {
    expect(resolveUrl('/d/x?${__url_time_range}', cell({}), grafana)).toBeNull();
  });

  it('gives null for ${labels.x} and ${value} with no single status series', () => {
    expect(resolveUrl('/d/x?j=${labels.job}', cell({}), grafana)).toBeNull();
    expect(resolveUrl('/d/x?v=${value}', cell({}), grafana)).toBeNull();
  });

  it('gives null for a schema error', () => {
    const spy = echo();
    expect(resolveUrl('/d/x?a=${job.x:csv}', cell({}), spy)).toBeNull();
    expect(resolveUrl('/d/x?a=${}', cell({}), spy)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('gives null when the final URL fails isAllowedUrl', () => {
    expect(resolveUrl('javascript:alert(1)', cell({}), echo())).toBeNull();
    expect(resolveUrl('${key}', cell({ key: 'javascript:alert(1)' }), echo())).toBe('javascript%3Aalert(1)');
    expect(resolveUrl('$target', cell({}), () => 'javascript:alert(1)')).toBeNull();
    expect(resolveUrl('file:///etc/passwd', cell({}), echo())).toBeNull();
    expect(resolveUrl(' \tvbscript:x', cell({}), echo())).toBeNull();
  });
  it('refuses an ssh URL whose host or user an SSH client could read as an option, and ssh: without //', () => {
    for (const url of [
      'ssh://-oProxyCommand%3Dtouch%20x',
      'ssh://%2DoProxyCommand=x',
      'ssh://u@-oX',
      'ssh://-oX@host',
      'ssh://%2Do@host',
      'ssh:host',
      'ssh:-oProxyCommand=x',
      'ssh:/x',
      'ssh://',
      'ssh://ho%20st',
      'ssh://x%20-oProxyCommand%3Dcalc%20h@host',
      'ssh://%20-oProxyCommand%3Dcalc@h',
      'ssh://$(id)@h',
      'ssh://u:-oProxyCommand%3Dx@h',
      'ssh://h/%20-oX',
      'ssh://h?-oX',
      'ssh://h#x',
    ]) {
      expect(resolveUrl(url, cell({}), echo())).toBeNull();
    }
    // a hostile value of the cell or of a variable cannot start the host with an option
    expect(resolveUrl('ssh://${key}', cell({ key: '-oProxyCommand=touch /tmp/x' }), echo())).toBeNull();
    expect(resolveUrl('ssh://${key}@host', cell({ key: 'x -oProxyCommand=calc h' }), echo())).toBeNull();
    expect(resolveUrl('ssh://$host', cell({}), () => 'ssh://-oProxyCommand=x')).toBeNull();
    expect(resolveUrl('ssh://admin@${key}', cell({ key: 'rtr-a.example.net' }), echo())).toBe(
      'ssh://admin@rtr-a.example.net'
    );
  });
  it('allows http, https, ssh and relative URLs', () => {
    for (const url of [
      'http://a.example/x',
      'HTTPS://a.example',
      'ssh://admin@192.0.2.1',
      ' SSH://h:22',
      'ssh://[2001:db8::1]',
      'ssh://ops.user@h.example:2222/',
      '/d/x',
      'x?y=1',
    ]) {
      expect(resolveUrl(url, cell({}), echo())).toBe(url);
    }
  });
});

/** The variable syntax of replaceVariables (scenes VARIABLE_REGEX), with one variable site = S. */
function legacy(s: string): string {
  return s.replace(
    /\$(\w+)|\[\[(\w+?)(?::(\w+))?\]\]|\$\{(\w+)(?:\.([^:^}]+))?(?::([^}]+))?\}/g,
    (whole, a, b, _f, c) => ((a ?? b ?? c) === 'site' ? 'S' : whole)
  );
}

describe('resolveTitle', () => {
  it('gets no format step and no encoding', () => {
    const spy = echo();
    expect(resolveTitle('Open ${key} $job ${job:csv}', cell({ key: 'a&b' }), spy)).toBe('Open a&b $job ${job:csv}');
    expect(spy.mock.calls[0][0]).toBe(`Open ${shield('a&b')} $job \${job:csv}`);
  });

  it('shields a $ in a cell value from Grafana and gives it back after', () => {
    const spy = vi.fn(grafana);
    expect(resolveTitle('Open ${key}', cell({ key: '$job ${site:csv}' }), spy)).toBe('Open $job ${site:csv}');
    expect(spy.mock.calls[0][0]).toBe(`Open ${shield('$job ${site:csv}')}`);
  });

  it('does not let a $ before a placeholder join the cell value into a dashboard variable', () => {
    const spy = echo();
    expect(resolveTitle('Cost $${key}', cell({ key: '{site}' }), spy)).toBe('Cost ${site}');
    expect(spy.mock.calls[0][0]).toBe(`Cost $${shield('{site}')}`);
  });

  it('keeps the old form [[name]] in a cell value as text', () => {
    const spy = vi.fn(legacy);
    expect(resolveTitle('Open ${key}', cell({ key: '[[site]]' }), spy)).toBe('Open [[site]]');
  });

  it('does not let the text around a placeholder join the cell value into a dashboard variable', () => {
    const spy = vi.fn(legacy);
    expect(resolveTitle('Open [[${key}]] $si${key}', cell({ key: 'te' }), spy)).toBe('Open [[te]] $site');
    expect(resolveTitle('Open [[${key}]]', cell({ key: 'site' }), spy)).toBe('Open [[site]]');
  });

  it('keeps the old form [[name]] of the title template a dashboard variable', () => {
    expect(resolveTitle('Open ${key} [[site]] $site', cell({ key: 'a' }), legacy)).toBe('Open a S S');
  });

  it('reads no label from the prototype of the labels object', () => {
    const scope: TemplateScope = { attr: attrs({}), labels: { job: 'node' } };
    expect(resolveTitle('Open [${labels.constructor}][${labels.toString}]', scope, echo())).toBe('Open [][]');
    expect(resolveUrl('/d/x?c=${labels.constructor}', scope, echo())).toBe('/d/x?c=');
  });

  it('gives null for a missing attribute, an unresolved placeholder or a schema error', () => {
    expect(resolveTitle('Open ${port}', cell({}), echo())).toBeNull();
    expect(resolveTitle('Open ${value}', cell({}), echo())).toBeNull();
    expect(resolveTitle('Open ${}', cell({}), echo())).toBeNull();
  });
});
