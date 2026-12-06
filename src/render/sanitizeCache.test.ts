import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearSanitizeCache,
  PURIFY_CONFIG,
  sanitizeCacheStats,
  SANITIZER_VERSION,
  sanitizeSvg,
  sanitizeSvgUncached,
} from './sanitize';
import { mountSvg } from './svgStage';

const demo = (n: string) => readFileSync(resolve(__dirname, `../../fixtures/demo/svg/${n}.svg`), 'utf8');
const NAMES = ['demo-l1', 'demo-l3', 'legacy-html-labels', 'hand-drawn', 'bare-end-dot'];
const svgOf = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${inner}</svg>`;
const distinct = (i: number) => svgOf(`<rect data-cell-id="c${i}" width="${i + 1}" height="1"/>`);
// A few nodes with a large preserved text payload cross the byte thresholds fast: many nodes would cost seconds.
// The sanitiser keeps the text, so the output is about as long as the input. Only the output bytes count.
const bigText = (id: string, chars: number) => svgOf(`<text data-cell-id="${id}">${'x'.repeat(chars)}</text>`);

// A draw.io html=1 label: the PNG fallback in the <switch> makes the input long, and the sanitiser removes it.
const withFallback = (id: string, chars: number) =>
  svgOf(
    `<switch><foreignObject width="1" height="1"><div xmlns="http://www.w3.org/1999/xhtml">${id}</div></foreignObject><image href="data:image/png;base64,${'A'.repeat(chars)}"/></switch>`
  );

const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h.toString(16);
};

beforeEach(() => clearSanitizeCache());

describe('sanitizeSvg cache: same output as the uncached sanitizer', () => {
  it.each(NAMES)('%s: first and second call equal the uncached result', (n) => {
    const text = demo(n);
    const expected = sanitizeSvgUncached(text);
    expect(sanitizeSvg(text)).toEqual(expected);
    expect(sanitizeSvg(text)).toEqual(expected);
  });

  it('adversarial input gives the same result', () => {
    const text = svgOf('<script>alert(1)</script><rect onclick="y()" width="1" height="1"/><use href="http://x/y#z"/>');
    expect(sanitizeSvg(text)).toEqual(sanitizeSvgUncached(text));
    expect(sanitizeSvg(text)).toEqual(sanitizeSvgUncached(text));
  });

  it('runs the sanitizer once for the same input', () => {
    const text = demo('demo-l3');
    sanitizeSvg(text);
    sanitizeSvg(text);
    sanitizeSvg(text);
    expect(sanitizeCacheStats().misses).toBe(1);
    expect(sanitizeCacheStats().hits).toBe(2);
  });

  it('does not store an input that throws', () => {
    expect(() => sanitizeSvg('not xml <')).toThrow(/Not an SVG/);
    expect(() => sanitizeSvg('not xml <')).toThrow(/Not an SVG/);
    expect(sanitizeCacheStats().entries).toBe(0);
  });
});

describe('sanitizeSvg cache: a different input never hits', () => {
  it('inputs that differ by one character give their own output', () => {
    const a = svgOf('<rect data-cell-id="a" width="1" height="1"/>');
    const b = svgOf('<rect data-cell-id="b" width="1" height="1"/>');
    const ra = sanitizeSvg(a);
    const rb = sanitizeSvg(b);
    expect(ra.svg).not.toBe(rb.svg);
    expect(ra.svg).toContain('data-cell-id="a"');
    expect(rb.svg).toContain('data-cell-id="b"');
    expect(sanitizeCacheStats().misses).toBe(2);
    expect(sanitizeCacheStats().hits).toBe(0);
  });

  it('the sanitized output of an input is its own entry when it is sanitized again', () => {
    const once = sanitizeSvg(demo('legacy-html-labels'));
    const twice = sanitizeSvg(once.svg);
    expect(twice).toEqual(sanitizeSvgUncached(once.svg));
    expect(sanitizeCacheStats().entries).toBe(2);
  });
});

describe('sanitizeSvg cache: bounds', () => {
  it('keeps at most 8 entries and evicts the oldest', () => {
    for (let i = 0; i < 9; i++) {
      sanitizeSvg(distinct(i));
    }
    expect(sanitizeCacheStats().entries).toBe(8);
    const before = sanitizeCacheStats().misses;
    sanitizeSvg(distinct(0)); // evicted: runs again
    expect(sanitizeCacheStats().misses).toBe(before + 1);
  });

  it('a hit keeps an entry alive', () => {
    for (let i = 0; i < 8; i++) {
      sanitizeSvg(distinct(i));
    }
    sanitizeSvg(distinct(0)); // now the newest
    sanitizeSvg(distinct(8)); // evicts distinct(1)
    const before = sanitizeCacheStats();
    sanitizeSvg(distinct(0));
    expect(sanitizeCacheStats().hits).toBe(before.hits + 1);
    sanitizeSvg(distinct(1));
    expect(sanitizeCacheStats().misses).toBe(before.misses + 1);
  });

  it('caches a diagram above 2.5 MB and hits on the second call', () => {
    const text = bigText('big', 2600000);
    const first = sanitizeSvg(text);
    expect(first.svg.length).toBeGreaterThan(2600000);
    expect(sanitizeCacheStats().entries).toBe(1);
    expect(sanitizeSvg(text)).toEqual(first);
    expect(sanitizeCacheStats()).toMatchObject({ hits: 1, misses: 1 });
  });

  it('counts the output bytes and the input bytes in their own budgets', () => {
    const text = bigText('big', 1000000);
    const out = sanitizeSvg(text);
    expect(sanitizeCacheStats()).toMatchObject({ bytes: 2 * out.svg.length, keyBytes: 2 * text.length });
  });

  it('the key byte cap evicts the oldest entries', () => {
    // Each input is about 2 * 9,000,000 = 18 MB, but its output is a few hundred bytes: the PNG fallback goes.
    const inputs = [0, 1].map((i) => withFallback(`k${i}`, 9000000));
    for (const input of inputs) {
      expect(sanitizeSvg(input).svg.length).toBeLessThan(1000);
    }
    const s = sanitizeCacheStats();
    expect(s.maxKeyBytes).toBe(32 * 1024 * 1024);
    expect(s.keyBytes).toBeLessThanOrEqual(s.maxKeyBytes);
    expect(s.entries).toBe(1);
    const before = sanitizeCacheStats();
    sanitizeSvg(inputs[1]);
    expect(sanitizeCacheStats().hits).toBe(before.hits + 1);
    sanitizeSvg(inputs[0]);
    expect(sanitizeCacheStats().misses).toBe(before.misses + 1);
  }, 60000);

  it('an input above the key cap is not stored', () => {
    // 2 * 17,000,000 input characters is above 32 MiB.
    const huge = withFallback('huge', 17000000);
    sanitizeSvg(huge);
    expect(sanitizeCacheStats()).toMatchObject({ entries: 0, keyBytes: 0 });
  }, 60000);

  it('the byte cap evicts the oldest entries', () => {
    // Each output is about 2 * 3,000,000 = 6 MB, so two fit in 16 MiB and three do not.
    for (let i = 0; i < 4; i++) {
      const out = sanitizeSvg(bigText(`g${i}`, 3000000));
      expect(out.svg.length).toBeGreaterThan(3000000);
    }
    const s = sanitizeCacheStats();
    expect(s.maxBytes).toBe(16 * 1024 * 1024);
    expect(s.bytes).toBeLessThanOrEqual(s.maxBytes);
    expect(s.entries).toBe(2);
    // The oldest entries are gone and the newest entry stays.
    const before = sanitizeCacheStats();
    sanitizeSvg(bigText('g3', 3000000));
    expect(sanitizeCacheStats().hits).toBe(before.hits + 1);
    sanitizeSvg(bigText('g0', 3000000));
    expect(sanitizeCacheStats().misses).toBe(before.misses + 1);
  }, 60000);

  it('stores one diagram of almost 16 MB of output', () => {
    // 2 * 8,000,000 output characters is 16 MB, just below 16 MiB.
    const text = bigText('max', 8000000);
    sanitizeSvg(text);
    expect(sanitizeCacheStats().entries).toBe(1);
    expect(sanitizeCacheStats().bytes).toBeLessThanOrEqual(sanitizeCacheStats().maxBytes);
    sanitizeSvg(text);
    expect(sanitizeCacheStats()).toMatchObject({ hits: 1, misses: 1 });
  }, 60000);

  it('an entry above the cap is not stored and keeps the other entries', () => {
    sanitizeSvg(distinct(0));
    // 2 * 8,500,000 output characters is above 16 MiB.
    const huge = bigText('huge', 8500000);
    expect(sanitizeSvg(huge).svg.length).toBeGreaterThan(8500000);
    expect(sanitizeCacheStats().entries).toBe(1);
    sanitizeSvg(huge);
    sanitizeSvg(distinct(0));
    expect(sanitizeCacheStats()).toMatchObject({ hits: 1, misses: 3 });
  }, 60000);
});

describe('sanitizeSvg cache: a caller cannot change the cache', () => {
  it('changing the returned counts does not change the next result', () => {
    const text = demo('legacy-html-labels');
    const first = sanitizeSvg(text);
    const snapshot = structuredClone(first);
    first.removed.elements = 999;
    first.svg = 'changed';
    expect(sanitizeSvg(text)).toEqual(snapshot);
  });

  it('changing a mounted DOM does not change the next result', () => {
    const text = demo('demo-l3');
    const expected = sanitizeSvgUncached(text).svg;
    const root = mountSvg(document.createElement('div'), sanitizeSvg(text).svg);
    root.replaceChildren();
    root.setAttribute('onload', 'x()');
    expect(sanitizeSvg(text).svg).toBe(expected);
    const again = mountSvg(document.createElement('div'), sanitizeSvg(text).svg);
    expect(again.childElementCount).toBeGreaterThan(0);
    expect(again.hasAttribute('onload')).toBe(false);
  });
});

describe('sanitizeSvg cache: key inputs', () => {
  it('the exported options are frozen and the same before and after a sanitize', () => {
    const before = JSON.stringify(PURIFY_CONFIG);
    expect(Object.isFrozen(PURIFY_CONFIG)).toBe(true);
    expect(Object.isFrozen(PURIFY_CONFIG.ADD_TAGS)).toBe(true);
    sanitizeSvgUncached(demo('legacy-html-labels'));
    expect(JSON.stringify(PURIFY_CONFIG)).toBe(before);
  });

  it('pins the sanitizer options to the version constant', () => {
    // When this fails, you changed PURIFY_CONFIG. Raise SANITIZER_VERSION and update the pin.
    expect([SANITIZER_VERSION, fnv(JSON.stringify(PURIFY_CONFIG))]).toEqual(['s2-4', '20d55fe5']);
  });
});

describe('sanitizeSvg cache: cost', () => {
  it('a hit on a 2,000 cell diagram costs a small part of a miss', () => {
    let cells = '';
    for (let i = 0; i < 2000; i++) {
      cells += `<g data-cell-id="c${i}"><rect x="${(i % 50) * 30}" y="${Math.floor(i / 50) * 30}" width="20" height="20" style="fill: red"/><text x="1" y="2">N${i}</text></g>`;
    }
    const text = svgOf(cells);
    const t0 = performance.now();
    const first = sanitizeSvg(text);
    const t1 = performance.now();
    const second = sanitizeSvg(text);
    const t2 = performance.now();
    console.log(`O7 cost: miss ${(t1 - t0).toFixed(1)} ms, hit ${(t2 - t1).toFixed(2)} ms`);
    expect(second).toEqual(first);
    expect(sanitizeCacheStats()).toMatchObject({ hits: 1, misses: 1 });
    // The speed ratio runs only in `npm run test:bench` (DMAP_BENCH set): on a loaded machine it can fail with no
    // regression. The hit and the equal output above always run.
    if (process.env.DMAP_BENCH) {
      expect(t2 - t1).toBeLessThan((t1 - t0) * 0.05);
    }
  }, 60000);
});
