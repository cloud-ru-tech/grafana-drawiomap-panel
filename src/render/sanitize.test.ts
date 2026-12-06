import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sanitizeSvg, sanitizeSvgUncached } from './sanitize';

const l3 = readFileSync(resolve(__dirname, '../../fixtures/demo/svg/demo-l3.svg'), 'utf8');
// An html=1 variant of demo-l3: every label is <switch><foreignObject/><image PNG/></switch>.
const legacy = readFileSync(resolve(__dirname, '../../fixtures/demo/svg/legacy-html-labels.svg'), 'utf8');
const wrap = (inner: string, rootAttrs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" ${rootAttrs}>${inner}</svg>`;

describe('sanitizeSvg: adversarial input', () => {
  it('removes scripts and event handlers', () => {
    const r = sanitizeSvg(wrap('<script>alert(1)</script><rect onclick="y()" width="1" height="1"/>', 'onload="x()"'));
    expect(r.svg).not.toContain('<script');
    expect(r.svg).not.toContain('onload');
    expect(r.svg).not.toContain('onclick');
    expect(r.removed.elements).toBeGreaterThanOrEqual(1);
    expect(r.removed.attributes).toBeGreaterThanOrEqual(2);
  });
  it('removes javascript: hrefs but keeps safe links', () => {
    const r = sanitizeSvg(
      wrap(
        '<a href="javascript:alert(1)"><rect width="1" height="1"/></a><a href="https://example.org/x"><rect width="1" height="1"/></a>'
      )
    );
    expect(r.svg).not.toContain('javascript:');
    expect(r.svg).toContain('https://example.org/x');
  });
  it('removes iframe, object and embed inside foreignObject but keeps the HTML label', () => {
    const r = sanitizeSvg(
      wrap(
        '<switch><foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml"><iframe srcdoc="&lt;script&gt;1&lt;/script&gt;"></iframe><object data="x.swf"></object><embed src="x"/><div>label</div></div></foreignObject><image href="data:image/png;base64,AAAA"/></switch>'
      )
    );
    expect(r.svg).not.toMatch(/<iframe|<object|<embed|srcdoc/);
    expect(r.svg).toContain('<foreignObject');
    expect(r.svg).toContain('label');
    expect(r.foreignObjects).toBe(1);
  });
  it('removes external <use> references and keeps local ones', () => {
    const r = sanitizeSvg(
      wrap(
        '<defs><rect id="ok" width="1" height="1"/></defs><use href="#ok"/><use xlink:href="https://evil.example/x.svg#a"/><use href="x.svg#b"/>'
      )
    );
    expect(r.svg).toContain('href="#ok"');
    expect(r.svg).not.toContain('evil.example');
    expect(r.svg).not.toContain('x.svg#b');
  });
  it('removes styles with external url() or @import and keeps local url(#id)', () => {
    const r = sanitizeSvg(
      wrap(
        '<style>@import url(https://evil.example/a.css);</style><style>.a{fill:red}</style><rect style="fill: url(http://evil.example/p.svg#g)" width="1" height="1"/><rect style="fill: url(#grad); stroke: light-dark(#000, #fff)" width="1" height="1"/>'
      )
    );
    expect(r.svg).not.toContain('evil.example');
    expect(r.svg).toContain('url(#grad)');
    expect(r.svg).toContain('light-dark(');
  });
  it('removes every <style> element, also inside foreignObject, and keeps inline style attributes', () => {
    // A stylesheet is global to the page: it can hide or change Grafana elements outside the panel.
    const r = sanitizeSvg(
      wrap(
        '<style>.a{fill:red}</style><switch><foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml"><style>body .grafana-app { display: none !important }</style><STYLE>.x{color:blue}</STYLE><div style="color: red">label</div></div></foreignObject></switch><defs><style type="text/css">svg ~ * { visibility: hidden }</style></defs>'
      )
    );
    expect(r.svg).not.toMatch(/<style/i);
    expect(r.svg).not.toContain('display: none');
    expect(r.svg).not.toContain('visibility');
    expect(r.svg).not.toContain('.a{fill:red}');
    expect(r.svg).toContain('style="color: red"');
    expect(r.svg).toContain('label');
    expect(r.removed.elements).toBeGreaterThanOrEqual(3);
  });
  it('turns the draw.io theme <style> into variables on the root and removes the <style>', () => {
    const id = 'ge-svg-FsRRRb8MO-OGrmC6xf82';
    const css = `@supports (color: light-dark(#000, #fff)) { #${id} { --ge-adaptive-bg: light-dark(#ffffff, var(--ge-dark-color, #121212)); } }`;
    const text = `<svg xmlns="http://www.w3.org/2000/svg" id="${id}" viewBox="0 0 10 10" style="color-scheme: light dark;"><defs><style type="text/css">${css}</style></defs><rect width="1" height="1" style="fill: var(--ge-adaptive-bg, #ffffff);"/></svg>`;
    const r = sanitizeSvg(text);
    expect(r.svg).not.toMatch(/<style/i);
    const root = new DOMParser().parseFromString(r.svg, 'image/svg+xml').documentElement;
    expect(root.getAttribute('style')).toContain('--ge-adaptive-bg: light-dark(#ffffff, #121212)');
    expect(root.getAttribute('style')).toContain('color-scheme');
    expect(r.svg).toContain('var(--ge-adaptive-bg, #ffffff)');
    expect(sanitizeSvg(r.svg).svg).toBe(r.svg);
  });
  it('sets no variable from a hostile <style>', () => {
    const r = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" id="a1" viewBox="0 0 10 10"><style>#a1 { --ge-x: url(https://evil.example/p) } svg { --ge-y: #fff }</style></svg>'
    );
    expect(r.svg).not.toContain('--ge-');
    expect(r.svg).not.toContain('evil.example');
  });
  it('keeps data URI images and drops nothing that is needed', () => {
    const r = sanitizeSvg(wrap('<image href="data:image/png;base64,iVBORw0KGgo=" width="1" height="1"/>'));
    expect(r.svg).toContain('data:image/png;base64,iVBORw0KGgo=');
  });
});

describe('sanitizeSvg: data attributes', () => {
  // The panel marks its own elements with data-* attributes (controls, open tooltips, legend rows, charts). A diagram
  // must not be able to set them: only data-cell-id and data-meta-* come from the diagram.
  const MARKERS = [
    'data-dmap-control="zoom"',
    'data-tooltip-open="true"',
    'data-dmap-legend-row="router"',
    'data-dmap-chart="1"',
    'data-dmap-interactive="true"',
    'data-plugin-sandbox="1"',
    'data-testid="x"',
    'data-drawio-x="1"',
  ];

  it('removes data-* attributes outside the allowlist and keeps data-cell-id and data-meta-*', () => {
    const attrs = MARKERS.join(' ');
    const out = clean(
      wrap(
        `<g data-cell-id="c1" data-meta-pg-kind="node" data-meta-label="Router A" ${attrs}><rect width="1" height="1" ${attrs}/></g>${fo(`<div ${attrs} data-meta-x="1">label</div>`)}`
      )
    );
    for (const m of MARKERS) {
      expect(out).not.toContain(m.split('=')[0]);
    }
    expect(out).toContain('data-cell-id="c1"');
    expect(out).toContain('data-meta-pg-kind="node"');
    expect(out).toContain('data-meta-label="Router A"');
    expect(out).toContain('data-meta-x="1"');
    expect(out).toContain('label');
  });

  it('counts the removed data-* attributes', () => {
    const r = sanitizeSvgUncached(wrap('<rect data-cell-id="a" data-dmap-control="x" data-tooltip-open="true"/>'));
    expect(r.removed.attributes).toBe(2);
  });

  it('removes data-meta without a name and a data-cell-id look-alike', () => {
    const out = clean(wrap('<rect data-meta-="1" data-cell-idx="1" data-cell="1" data-cell-id="ok"/>'));
    expect(out).not.toMatch(/data-meta-=|data-cell-idx|data-cell=/);
    expect(out).toContain('data-cell-id="ok"');
  });

  it('keeps every data-cell-id and data-meta-* of the demo diagrams and is idempotent', () => {
    for (const text of [l3, legacy]) {
      const once = sanitizeSvg(text).svg;
      expect(sanitizeSvg(once).svg).toBe(once);
      const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
      expect(count(once, /\sdata-cell-id="/g)).toBe(count(text, /\sdata-cell-id="/g));
      expect(count(once, /\sdata-meta-[\w-]+="/g)).toBe(count(text, /\sdata-meta-[\w-]+="/g));
      expect(once).not.toMatch(/\sdata-(?!cell-id=|meta-)/);
    }
  });
});

describe('sanitizeSvg: remote images', () => {
  it('removes the URL of an <image> and an <feImage> that is not a data: image', () => {
    const out = clean(
      wrap(
        '<image href="https://evil.example/a.png" width="1" height="1"/><image xlink:href="http://evil.example/b.png"/><image href="//evil.example/c.png"/><image href="pixel.png"/><image href="/public/img/d.png"/><filter id="f"><feImage href="https://evil.example/e.svg"/><feImage xlink:href="https://evil.example/f.svg"/></filter>'
      )
    );
    expect(out).not.toMatch(/evil\.example|pixel\.png|\/public\/img/);
    expect(out).toContain('<image');
    expect(out).toContain('<feImage');
  });

  it('removes an image URL that only looks like a data: image', () => {
    const out = clean(
      wrap(
        '<image href=" https://evil.example/data:image/png"/><image href="data:text/html,x"/><image href="DATA:image/svg+xml,x"/><image href="javascript:1"/>'
      )
    );
    expect(out).not.toMatch(/evil\.example|text\/html|javascript|DATA:/);
  });

  it('counts each removed image URL', () => {
    const r = sanitizeSvgUncached(
      wrap('<image href="https://evil.example/a.png"/><image xlink:href="https://evil.example/b.png"/>')
    );
    expect(r.removed.attributes).toBe(2);
  });

  it('removes the src of an HTML <img> in a label that is not a data: image, and every srcset', () => {
    const out = clean(
      wrap(
        fo(
          '<img src="https://evil.example/a.png"/><img src="//evil.example/b.png"/><img src="pixel.png"/><img src="#x"/><img src="data:image/png;base64,AAAA" srcset="https://evil.example/c.png 2x"/><picture><source srcset="https://evil.example/d.png"/><img srcset="data:image/png;base64,AAAA 1x, https://evil.example/e.png 2x"/></picture><table background="https://evil.example/f.png"><tr><td background="https://evil.example/g.png">cell</td></tr></table>label'
        )
      )
    );
    expect(out).not.toMatch(/evil\.example|pixel\.png|srcset|background=|src="#x"/);
    expect(out).toContain('<img src="data:image/png;base64,AAAA"');
    expect(out).toContain('label');
  });

  it('removes the src of an HTML <img> that the HTML parser makes from an <image>', () => {
    const out = clean(wrap(fo('<image src="https://evil.example/a.png"/>label')));
    expect(out).toContain('<img');
    expect(out).not.toContain('evil.example');
  });

  it('keeps an embedded feImage and a data: image with an uppercase type', () => {
    const out = clean(
      wrap(
        `<filter id="f"><feImage href="data:image/gif;base64,R0lGOD"/></filter><image href="data:IMAGE/png;base64,AAAA" width="1" height="1"/>${fo('<img src="data:IMAGE/png;base64,BBBB"/>label')}`
      )
    );
    expect(out).toContain('href="data:image/gif;base64,R0lGOD"');
    expect(out).toContain('href="data:IMAGE/png;base64,AAAA"');
    expect(out).toContain('src="data:IMAGE/png;base64,BBBB"');
  });

  it('keeps a data: image with a mixed-case scheme and writes the scheme in lower case', () => {
    const out = clean(
      wrap(
        `<filter id="f"><feImage href="DaTa:image/gif;base64,R0lGOD"/></filter><image xlink:href=" DATA:image/png;base64,AAAA"/>${fo('<img src="Data:image/png;base64,BBBB"/>label')}`
      )
    );
    expect(out).toContain('href="data:image/gif;base64,R0lGOD"');
    expect(out).toContain('href="data:image/png;base64,AAAA"');
    expect(out).toContain('src="data:image/png;base64,BBBB"');
  });

  it('keeps a data: image and a local #fragment', () => {
    const out = clean(
      wrap(
        '<defs><rect id="src" width="1" height="1"/></defs><image href="data:image/png;base64,AAAA" width="1" height="1"/><image xlink:href="data:image/svg+xml;base64,PHN2Zy8+"/><filter id="f"><feImage href="#src"/></filter>'
      )
    );
    expect(out).toContain('href="data:image/png;base64,AAAA"');
    expect(out).toContain('data:image/svg+xml;base64,PHN2Zy8+');
    expect(out).toContain('href="#src"');
  });
});

describe('sanitizeSvg: external references in SVG attributes', () => {
  it('removes a presentation attribute that references another resource and keeps colours and url(#id)', () => {
    const out = clean(
      wrap(
        `<defs><linearGradient id="grad1"/></defs><rect filter="url(https://evil.example/f.svg#a)" fill="url(https://evil.example/p.svg#g)" stroke="url('//evil.example/s')" clip-path="url(x.svg#c)" mask="u\\72 l(https://evil.example/m)" marker-end="url(https://evil.example/m.svg#e)" cursor="url(https://evil.example/c.cur), auto" width="1" height="1"/><rect id="keep" fill="url(#grad1)" stroke="red" filter="none" clip-path="url( '#grad1' )" width="1" height="1"/>`
      )
    );
    expect(out).not.toMatch(/evil\.example|x\.svg|\\72/);
    expect(out).toContain('fill="url(#grad1)"');
    expect(out).toContain('stroke="red"');
    expect(out).toContain('filter="none"');
    expect(out).toContain('clip-path="url( \'#grad1\' )"');
  });

  it('reads only CSS white space before the #: a no-break space makes the URL not local', () => {
    const out = clean(wrap('<rect filter="url(\u00A0#x)" fill="url( #grad1)" width="1" height="1"/>'));
    expect(out).not.toContain('filter=');
    expect(out).toContain('fill="url( #grad1)"');
  });

  it('removes an href that is not local on an element that is not a link', () => {
    const out = clean(
      wrap(
        '<defs><linearGradient id="grad1"/><linearGradient id="g2" href="https://evil.example/g.svg#x"/><linearGradient id="g3" href="#grad1"/><pattern id="p" xlink:href="x.svg#p"/></defs><a href="https://example.org/x"><text>link</text></a>'
      )
    );
    expect(out).not.toMatch(/evil\.example|x\.svg/);
    expect(out).toContain('href="#grad1"');
    expect(out).toContain('href="https://example.org/x"');
  });
});

describe('sanitizeSvg: element and attribute names in another case', () => {
  // The structural rules see the XML tree, where names keep their case; DOMPurify parses the HTML serialisation,
  // which lowercases them. Both passes must treat <SWITCH> and <switch> the same.
  it('handles uppercase SWITCH, USE, STYLE and CONTENT in the first pass', () => {
    const text = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" CONTENT="&lt;mxfile&gt;"><SWITCH><foreignObject width="10" height="10"><div xmlns="${XH}">label</div></foreignObject><IMAGE href="data:image/png;base64,AAAA"/></SWITCH><defs><rect id="ok" width="1" height="1"/></defs><USE href="https://evil.example/u.svg#a"/><USE/><USE href="#ok"/><STYLE>.a{fill:red}</STYLE><rect STYLE="fill: url(https://evil.example/p)" width="1" height="1"/></svg>`;
    const first = sanitizeSvgUncached(text);
    expect(first.svg).not.toMatch(/<image|evil\.example|<style|content=|\.a\{/i);
    expect((first.svg.match(/<use/g) ?? []).length).toBe(1);
    expect(first.svg).toContain('href="#ok"');
    expect(first.svg).toContain('label');
    expect(first.removed.images).toBe(1);
    expect(sanitizeSvgUncached(first.svg).svg).toBe(first.svg);
  });
});

describe('sanitizeSvg: external URLs in style attributes', () => {
  it.each([
    ['a CSS escape in url', 'fill: u\\72 l(https://evil.example/p)'],
    ['an escaped parenthesis', 'fill: url\\(https://evil.example/p)'],
    ['an unclosed url', 'fill: url(https://evil.example/p'],
    ['a quoted url with a space', 'fill: url( " https://evil.example/p" )'],
    ['image-set', 'background-image: image-set("https://evil.example/a.png" 1x)'],
    ['-webkit-image-set', 'background-image: -webkit-image-set("https://evil.example/a.png" 1x)'],
    ['src()', 'background-image: src("https://evil.example/a.png")'],
    ['image()', 'background-image: image("https://evil.example/a.png")'],
    ['upper case', 'background: URL(https://evil.example/a.png)'],
  ])('removes a style with %s', (_name, style) => {
    const css = style.replace(/"/g, '&quot;');
    const out = clean(wrap(`<rect style="${css}" width="1" height="1"/>${fo(`<div style="${css}">label</div>`)}`));
    expect(out).not.toContain('evil.example');
    expect(out).toContain('label');
  });

  it('keeps local url(#id) styles and plain draw.io styles', () => {
    const out = clean(
      wrap(
        `<rect style="fill: url(#grad); stroke: url( '#g2' )" width="1" height="1"/>${fo('<div style="font-family: Helvetica; color: light-dark(#000, #fff); background-image: none">label</div>')}`
      )
    );
    expect(out).toContain('url(#grad)');
    expect(out).toContain("url( '#g2' )");
    expect(out).toContain('font-family: Helvetica');
  });
});

describe('sanitizeSvg: draw.io export', () => {
  it('drops PNG label fallbacks inside <switch> and keeps foreignObject', () => {
    const r = sanitizeSvg(legacy);
    expect(r.removed.images).toBe(52);
    expect(r.svg).not.toMatch(/<image[^>]*data:image\/png/);
    expect(r.foreignObjects).toBeGreaterThan(0);
    expect(r.svg.length).toBeLessThan(legacy.length / 2);
  });
  it('passes native text labels through with zero foreignObject count', () => {
    const r = sanitizeSvg(l3);
    expect(r.foreignObjects).toBe(0);
    expect(r.removed.images).toBe(0);
    expect((r.svg.match(/<text/g) ?? []).length).toBe((l3.match(/<text/g) ?? []).length);
  });
  it('keeps data-cell-id, data-meta-*, pointer-events and light-dark styles', () => {
    const r = sanitizeSvg(l3);
    expect((r.svg.match(/data-cell-id="/g) ?? []).length).toBe(100);
    expect(r.svg).toContain('data-meta-pg-id="isp-a:pppoe-&gt;rtr-a:wan1"');
    expect(r.svg).toContain('pointer-events="stroke"');
    expect(r.svg).toContain('light-dark(');
    expect(r.svg).toMatch(/<svg[^>]*viewBox="0 0 /);
  });
  it('strips the embedded diagram copy and the XML prolog', () => {
    const r = sanitizeSvg(
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" content="&lt;mxfile&gt;"><g/></svg>'
    );
    expect(r.svg.startsWith('<svg')).toBe(true);
    expect(r.svg).not.toContain('content=');
  });
  it('throws on a non-SVG document', () => {
    expect(() => sanitizeSvg('<html><body/></html>')).toThrow(/Not an SVG/);
    expect(() => sanitizeSvg('not xml <')).toThrow(/Not an SVG/);
  });
});

describe('sanitizeSvg: idempotence', () => {
  it('produces output that sanitizes again without a parse error', () => {
    const once = sanitizeSvg(legacy);
    const twice = sanitizeSvg(once.svg);
    expect(twice.svg).toContain('data-cell-id="pg-node~rtr-a"');
    expect(twice.foreignObjects).toBe(once.foreignObjects);
  });
});

describe('sanitizeSvgUncached in the Grafana frontend sandbox', () => {
  it('does not need structuredClone: the sandbox cannot clone the options of the plugin', () => {
    const original = globalThis.structuredClone;
    globalThis.structuredClone = () => {
      throw new DOMException('#<Object> could not be cloned.', 'DataCloneError');
    };
    try {
      const { svg } = sanitizeSvgUncached(
        '<svg xmlns="http://www.w3.org/2000/svg"><g data-cell-id="a"><rect/></g></svg>'
      );
      expect(svg).toContain('data-cell-id="a"');
    } finally {
      globalThis.structuredClone = original;
    }
  });
});

// Hostile inputs that are well-formed XML (parseSvg rejects anything else before the sanitiser runs). Each one
// checks two things: the dangerous part is gone, and the output sanitises again to the same string (stored diagrams
// are sanitised twice). The structure of the tree is what the HTML parser makes of the serialised XML; a change of
// the DOMPurify input (string or node) changes what these inputs produce. See docs/security.md.
const XH = 'http://www.w3.org/1999/xhtml';
const fo = (inner: string) =>
  `<switch><foreignObject width="10" height="10"><div xmlns="${XH}">${inner}</div></foreignObject></switch>`;

/** The sanitised output, which must be a fixed point of the sanitiser. */
function clean(text: string): string {
  const once = sanitizeSvgUncached(text).svg;
  expect(sanitizeSvgUncached(once).svg).toBe(once);
  return once;
}

describe('sanitizeSvg: namespace confusion and mXSS', () => {
  it('removes an HTML element that is not inside a foreignObject', () => {
    const out = clean(wrap(`<p xmlns="${XH}"><img src="x" onerror="alert(1)"/></p><text>after</text>`));
    expect(out).not.toMatch(/<p[ >]|<img|onerror/);
  });
  it('removes an element with an HTML name in the svg namespace', () => {
    const out = clean(wrap('<p>x<rect width="1" height="1"/></p><div>y</div><text>after</text>'));
    expect(out).not.toMatch(/<p[ >]|<div/);
  });
  it('removes a font element that breaks out of the svg in the HTML parser', () => {
    const out = clean(
      wrap(
        '<font color="red"><image href="data:image/png;base64,AAAA" src="x"/><a href="https://example.org"><text>t</text></a></font><text>after</text>'
      )
    );
    expect(out).not.toMatch(/<font|<img|src="x"/);
  });
  it('removes handlers from elements written in another case', () => {
    const out = clean(wrap('<Rect width="1" height="1" onclick="1" onClick="2" ONLOAD="3"/><LINEARGRADIENT id="g"/>'));
    expect(out).not.toMatch(/onclick|onload/i);
  });
  it('keeps a tag in text as text', () => {
    const out = clean(
      wrap(
        '<title>&lt;img src=x onerror=alert(1)&gt;</title><desc>&lt;/desc&gt;&lt;script&gt;1&lt;/script&gt;</desc><text>a&lt;b</text>'
      )
    );
    expect(out).not.toMatch(/<img|<script|<\/desc><\/desc>/);
    expect(out).toContain('&lt;img');
    expect(out).toContain('a&lt;b');
  });
  it('keeps a CDATA section as text', () => {
    const out = clean(wrap('<desc><![CDATA[<img src=x onerror=alert(1)>]]></desc>'));
    expect(out).not.toMatch(/<img|CDATA/);
  });
  it('removes a comment with a tag and a processing instruction', () => {
    const out = clean(
      wrap(
        '<!-- <img src=x onerror=alert(1)> --><!-- plain --><?xml-stylesheet href="https://evil.example/a.css"?><rect/>'
      )
    );
    expect(out).not.toMatch(/onerror|xml-stylesheet|evil\.example/);
    expect(out).toContain('<rect/>');
  });
  it('removes an attribute value that closes a style or a title element', () => {
    const out = clean(wrap('<rect title="&lt;/style&gt;&lt;img src=x onerror=alert(1)&gt;" data-x="--!&gt;"/>'));
    expect(out).not.toMatch(/title=|data-x=|onerror/);
    expect(out).toContain('<rect/>');
  });
  it('removes animation of a URL attribute', () => {
    const out = clean(
      wrap(
        '<a><animate attributeName="href" values="javascript:alert(1)"/><set attributeName="href" to="javascript:alert(1)"/><text>t</text></a>'
      )
    );
    expect(out).not.toContain('javascript:');
  });
  it('removes MathML inside and outside a foreignObject', () => {
    const out = clean(
      wrap(
        `<math xmlns="http://www.w3.org/1998/Math/MathML"><mtext><img src="x" onerror="alert(1)"/></mtext></math>${fo('<math xmlns="http://www.w3.org/1998/Math/MathML"><annotation-xml encoding="text/html"><img src="x" onerror="alert(1)"/></annotation-xml></math>')}`
      )
    );
    expect(out).not.toMatch(/<math|annotation-xml|<img|onerror/);
  });
  it('removes a noscript with a closing tag in an attribute', () => {
    const out = clean(
      wrap(fo('<noscript><p title="&lt;/noscript&gt;&lt;img src=x onerror=alert(1)&gt;"></p></noscript>'))
    );
    expect(out).not.toMatch(/noscript|onerror/);
  });
  it('removes meta, link, base, template, form and ping', () => {
    const out = clean(
      wrap(
        `<a href="https://example.org" ping="https://evil.example"><rect/></a>${fo('<meta http-equiv="refresh" content="0;url=https://evil.example"/><link rel="stylesheet" href="https://evil.example/a.css"/><base href="https://evil.example/"/><template><img src="x" onerror="alert(1)"/></template><form action="https://evil.example"><input name="a"/><button formaction="javascript:1">x</button></form>')}`
      )
    );
    expect(out).not.toMatch(/<meta|<link|<base|<template|<form|<input|<button|ping=|evil\.example|onerror/);
    expect(out).toContain('href="https://example.org"');
  });
  it('removes handlers from HTML inside a lowercase foreignobject', () => {
    const out = clean(
      wrap(
        `<foreignobject width="10" height="10"><div xmlns="${XH}"><img src="x" onerror="alert(1)"/>label</div></foreignobject>`
      )
    );
    expect(out).not.toContain('onerror');
    expect(out).toContain('label');
  });
  it('removes an id or a name that clobbers a document property', () => {
    const out = clean(wrap('<rect id="location"/><rect id="body"/><a name="cookie"><rect/></a><rect id="fine"/>'));
    expect(out).not.toMatch(/location|cookie|id="body"/);
    expect(out).toContain('id="fine"');
  });
  it('removes a data: URL on an element that is not an image', () => {
    const out = clean(wrap('<a href="data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;"><rect/></a>'));
    expect(out).not.toContain('data:text/html');
  });
  it('keeps a data: image, a local use and a plain href', () => {
    const out = clean(
      wrap(
        '<defs><rect id="ok" width="1" height="1"/></defs><image href="data:image/png;base64,AAAA" width="1" height="1"/><use href="#ok"/><a href="https://example.org/x" target="_blank"><text>t</text></a>'
      )
    );
    expect(out).toContain('data:image/png;base64,AAAA');
    expect(out).toContain('href="#ok"');
    expect(out).toContain('href="https://example.org/x"');
  });
});
