import DOMPurify, { type Config, type DOMPurify as DOMPurifyInstance } from 'dompurify';

export interface SanitizeResult {
  svg: string;
  removed: { elements: number; attributes: number; images: number };
  foreignObjects: number;
}

import { extractThemeVars } from './themeVars';
import { jsonCopy } from '../util/json';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function parseSvg(text: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.localName !== 'svg' || root.namespaceURI !== SVG_NS || doc.querySelector('parsererror')) {
    throw new Error('Not an SVG document');
  }
  return root as unknown as SVGSVGElement;
}

/**
 * CSS that can load a resource with no url() token: `image-set()` and `-webkit-image-set()` take plain strings, so do
 * `src()` and `image()`. A backslash can spell any name as an escape (`u\72 l(`), and draw.io never writes one.
 */
const EXTERNAL_CSS = /@import|\\|image-set\(|\bsrc\(|\bimage\(/i;

/** true when a CSS text references anything that is not a local #id */
function hasExternalUrl(cssText: string): boolean {
  if (EXTERNAL_CSS.test(cssText)) {
    return true;
  }
  // No closing parenthesis needed: CSS reads an unclosed url( up to the end of the text.
  // CSS white space only: \s would also skip a no-break space, which CSS reads as part of the URL.
  const re = /url\([ \t\n\r\f]*['"]?[ \t\n\r\f]*(.?)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cssText))) {
    if (m[1] !== '#') {
      return true;
    }
  }
  return false;
}

const deepFreeze = <T extends object>(o: T): T => {
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object') {
      deepFreeze(v);
    }
  }
  return Object.freeze(o);
};

// Frozen: DOMPurify lowercases array entries of the config in place, so each call gets a deep copy and the original
// never changes. The copy is `jsonCopy`, not `structuredClone`: the Grafana frontend sandbox cannot clone an object of
// the plugin. Entries are already in the lowercase form that DOMPurify expects. The cache pin hashes this object.
export const PURIFY_CONFIG: Config = deepFreeze({
  USE_PROFILES: { svg: true, svgFilters: true, html: true },
  // DOMPurify forbids foreignObject by default; the spec keeps HTML labels. The html profile
  // sanitises their content; iframe/object/embed/script are forbidden below.
  // DOMPurify does not allow `use`. Pass 1 removes every `use` that does not point to a local #id.
  ADD_TAGS: ['foreignobject', 'switch', 'use'],
  // Without this, DOMPurify removes every HTML element inside foreignObject (the label text).
  HTML_INTEGRATION_POINTS: { foreignobject: true, 'annotation-xml': true },
  ADD_ATTR: ['data-cell-id', 'pointer-events', 'requiredfeatures', 'color-scheme', 'xml:space'],
  FORBID_TAGS: [
    'iframe',
    'object',
    'embed',
    'script',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'link',
    'meta',
    'base',
    'template',
    'math',
    'audio',
    'video',
    'style',
  ],
  FORBID_ATTR: ['srcdoc', 'formaction', 'action', 'ping'],
  ADD_DATA_URI_TAGS: ['image', 'feimage'],
  // DOMPurify checks the value of every data-* attribute; the hook of `svgPurifier` then removes the names outside the allowlist.
  ALLOW_DATA_ATTR: true,
  RETURN_DOM: true,
});

/**
 * The data-* attributes that the panel reads from a diagram: the cell id and the cell attributes (`data-meta-*`). The
 * panel writes other data-* names on its own elements (controls, open tooltips, legend rows, charts); a diagram that
 * carries them could look like a panel element, so the sanitizer removes them.
 */
const DIAGRAM_DATA_ATTR = /^data-(?:cell-id|meta-.+)$/;
/**
 * View mode fetches no image from a diagram. An `<image>` or `<feImage>` loads only an embedded image or a local
 * reference; an HTML `<img>` in a label loads only an embedded image. The scheme and the type are not case sensitive.
 */
const LOCAL_IMAGE_URL = /^(?:data:image\/|#)/i;
const EMBEDDED_IMAGE_URL = /^data:image\//i;
const IMAGE_TAGS = new Set(['image', 'feimage']);
/** Elements whose href is a navigation link, not a resource: DOMPurify checks its scheme. */
const LINK_TAGS = new Set(['a', 'area']);
/** HTML attributes that load an image from a URL list or with no URL check: `srcset` (img, source) and `background`. */
const REMOTE_IMAGE_ATTRS = new Set(['srcset', 'background']);
/** Attributes whose value can reference a resource with url(): the style and the SVG presentation attributes. */
const CSS_URL_ATTRS = new Set([
  'style',
  'fill',
  'stroke',
  'filter',
  'clip-path',
  'mask',
  'marker',
  'marker-start',
  'marker-mid',
  'marker-end',
  'cursor',
  'color-profile',
]);

/** The URL after the clean-up of a URL parser: no leading C0 controls and spaces, no tab and no line break. */
const cleanedUrl = (url: string) => url.replace(/^[\u0000- ]+/, '').replace(/[\t\n\r]/g, '');

/** True for an attribute whose value is the URL of an image: `<image>` and `<feImage>` href, `<img>` src. */
const isImageUrl = (tag: string, name: string) =>
  ((name === 'href' || name === 'xlink:href') && IMAGE_TAGS.has(tag)) || (name === 'src' && tag === 'img');

/**
 * True when the hook removes the attribute: a data-* name outside the allowlist, a style or presentation attribute
 * that references another resource, a resource href that is not local, or an image URL that is not embedded.
 */
function dropsAttribute(tag: string, name: string, value: string): boolean {
  if (name.startsWith('data-')) {
    return !DIAGRAM_DATA_ATTR.test(name);
  }
  if (REMOTE_IMAGE_ATTRS.has(name)) {
    return true;
  }
  if (CSS_URL_ATTRS.has(name)) {
    return hasExternalUrl(value);
  }
  if (name === 'href' || name === 'xlink:href') {
    if (LINK_TAGS.has(tag)) {
      return false;
    }
    const url = cleanedUrl(value);
    return IMAGE_TAGS.has(tag) ? !LOCAL_IMAGE_URL.test(url) : !url.startsWith('#');
  }
  if (name === 'src' && tag === 'img') {
    return !EMBEDDED_IMAGE_URL.test(cleanedUrl(value));
  }
  // the embedded copy of the diagram XML (xmlsvg export)
  return name === 'content' && tag === 'svg';
}

/**
 * Removes the `<image>` fallbacks of every `<switch>`, in any case of the names. draw.io 32 writes
 * <switch><foreignObject>HTML</foreignObject><image href="data:image/png..."/></switch>; browsers take the
 * foreignObject branch, so the PNG is dead weight. Returns the number of removed images.
 */
function dropSwitchFallbacks(root: Element): number {
  let count = 0;
  for (const sw of Array.from(root.getElementsByTagName('*'))) {
    if (sw.localName.toLowerCase() !== 'switch') {
      continue;
    }
    for (const child of Array.from(sw.children)) {
      if (child.localName.toLowerCase() === 'image') {
        child.remove();
        count++;
      }
    }
  }
  return count;
}

let purifier: DOMPurifyInstance | undefined;

/**
 * A DOMPurify instance of its own, so that the hook below applies to the SVG sanitizer only. The hook only removes
 * attributes: everything it keeps still takes the normal DOMPurify checks. Part of SANITIZER_VERSION. Made at the first
 * sanitize, not at import: a module that imports this file must also load where no DOM exists.
 */
function svgPurifier(): DOMPurifyInstance {
  if (!purifier) {
    purifier = DOMPurify(window);
    purifier.addHook('uponSanitizeAttribute', (node, data) => {
      const tag = node.localName.toLowerCase();
      if (dropsAttribute(tag, data.attrName, data.attrValue)) {
        data.keepAttr = false;
      } else if (isImageUrl(tag, data.attrName) && !data.attrValue.startsWith('data:')) {
        // DOMPurify accepts a data: URL only with the scheme in lower case. The kept URL is a data:image/ URL in some
        // case or a #fragment; write the scheme of a data: URL in lower case so that DOMPurify keeps it.
        const url = cleanedUrl(data.attrValue);
        if (EMBEDDED_IMAGE_URL.test(url)) {
          data.attrValue = `data:${url.slice('data:'.length)}`;
        }
      }
    });
  }
  return purifier;
}

export function sanitizeSvgUncached(text: string): SanitizeResult {
  const root = parseSvg(text);
  const removed = { elements: 0, attributes: 0, images: 0 };

  // Pass 1: structural, on the XML tree. Names keep their case here; the HTML parser of DOMPurify lowercases them.
  // So each rule here is either case-insensitive, or DOMPurify and its hook apply it again on the lowercased tree.
  // The rules that run here first only save work: the PNG fallbacks and the diagram copy are most of a legacy export.
  removed.images += dropSwitchFallbacks(root);
  root.removeAttribute('content'); // embedded copy of the diagram XML (xmlsvg export); the hook drops it in any case
  // A <style> element applies to the whole page, not only to the SVG: it can hide or restyle Grafana.
  // draw.io writes inline style attributes only, so remove every <style> element (FORBID_TAGS removes it in any case).
  // Before that, keep the --ge-* colour variables (draw.io auto theme) in a strict, value-checked form.
  const themeVars = extractThemeVars(
    Array.from(root.querySelectorAll('style'), (st) => st.textContent ?? ''),
    root.getAttribute('id')
  );
  for (const st of Array.from(root.querySelectorAll('style'))) {
    st.remove();
    removed.elements++;
  }

  // Pass 2: DOMPurify.
  const serialized = new XMLSerializer().serializeToString(root);
  const purify = svgPurifier();
  const body = purify.sanitize(serialized, jsonCopy(PURIFY_CONFIG)) as unknown as HTMLElement;
  removed.elements += purify.removed.filter((r) => 'element' in r).length;
  removed.attributes += purify.removed.filter((r) => 'attribute' in r).length;
  purify.removed.length = 0; // DOMPurify keeps the removed nodes until the next call
  const svg = body.querySelector('svg');
  if (!svg) {
    throw new Error('Not an SVG document');
  }
  // Pass 3: structural, on the lowercased tree, so that the output is a fixed point of the sanitizer.
  removed.images += dropSwitchFallbacks(svg);
  // The hook removed every href of a <use> that is not a local #id; a <use> with no reference left goes too.
  for (const use of Array.from(svg.querySelectorAll('use'))) {
    if (!use.hasAttribute('href') && !use.hasAttribute('xlink:href')) {
      use.remove();
      removed.elements++;
    }
  }
  const foreignObjects = svg.querySelectorAll('foreignObject').length;
  // XML serialisation: the output must parse again as image/svg+xml (stored diagrams are sanitised twice).
  // Literal xmlns attributes (e.g. on HTML label divs) make XMLSerializer write xmlns twice; it declares namespaces itself.
  for (const el of [svg, ...Array.from(svg.querySelectorAll('*'))]) {
    el.removeAttribute('xmlns');
  }
  if (themeVars.size) {
    // The values are plain colours (themeVars.ts), so a string append cannot add a property or close the attribute.
    const decls = [...themeVars].map(([name, value]) => `${name}: ${value};`).join(' ');
    const current = (svg.getAttribute('style') ?? '').trim();
    svg.setAttribute('style', current ? `${current}${current.endsWith(';') ? '' : ';'} ${decls}` : decls);
  }
  return { svg: new XMLSerializer().serializeToString(svg), removed, foreignObjects };
}

/**
 * Names the version of the sanitizer code: PURIFY_CONFIG, the attribute hook, the structural pass, the theme variable
 * step and the serialisation. Raise it when any of them changes. A test pins it next to a digest of PURIFY_CONFIG, so a
 * change of the options shows up in review. The cache needs no version in its key: it lives in this module.
 */
export const SANITIZER_VERSION = 's2-4';

const MAX_ENTRIES = 8;
/** 2 bytes per UTF-16 character of the stored output. One diagram with up to 8 million characters of output fits. */
const MAX_BYTES = 16 * 1024 * 1024;
/**
 * 2 bytes per UTF-16 character of the input strings (the keys). The panel options hold the current input, but an entry
 * keeps an old input alive after an edit, so the keys have a budget too. One xmlsvg export of up to 16 million
 * characters (its embedded diagram copy and PNG fallbacks make the input much longer than the output) fits.
 */
const MAX_KEY_BYTES = 32 * 1024 * 1024;

interface CacheEntry {
  result: SanitizeResult;
  bytes: number;
  keyBytes: number;
}

// Strings and numbers only, never a DOM node: every caller parses its own copy of `svg`.
// The Map compares keys by full string equality, so no other input can reach this output.
// The key is the input itself, with no SANITIZER_VERSION prefix: the cache lives in this module, so the code that
// reads an entry is always the code (and the version) that stored it. A prefix would copy every input string.
const cache = new Map<string, CacheEntry>();
let cacheBytes = 0;
let cacheKeyBytes = 0;
let hits = 0;
let misses = 0;

const copyOf = (r: SanitizeResult): SanitizeResult => ({
  svg: r.svg,
  removed: { ...r.removed },
  foreignObjects: r.foreignObjects,
});

/**
 * sanitizeSvgUncached with a bounded LRU cache keyed by the exact input string.
 * It returns what sanitizeSvgUncached returns for that input. An input that throws is not cached.
 */
export function sanitizeSvg(text: string): SanitizeResult {
  const hit = cache.get(text);
  if (hit) {
    hits++;
    cache.delete(text); // re-insert: the newest entry goes last
    cache.set(text, hit);
    return copyOf(hit.result);
  }
  misses++;
  const result = sanitizeSvgUncached(text);
  const bytes = 2 * result.svg.length;
  const keyBytes = 2 * text.length;
  if (bytes <= MAX_BYTES && keyBytes <= MAX_KEY_BYTES) {
    cache.set(text, { result: copyOf(result), bytes, keyBytes });
    cacheBytes += bytes;
    cacheKeyBytes += keyBytes;
    for (const [oldKey, old] of cache) {
      if (cache.size <= MAX_ENTRIES && cacheBytes <= MAX_BYTES && cacheKeyBytes <= MAX_KEY_BYTES) {
        break;
      }
      cache.delete(oldKey);
      cacheBytes -= old.bytes;
      cacheKeyBytes -= old.keyBytes;
    }
  }
  return result;
}

export function clearSanitizeCache(): void {
  cache.clear();
  cacheBytes = 0;
  cacheKeyBytes = 0;
  hits = 0;
  misses = 0;
  if (purifier) {
    purifier.removed.length = 0;
  }
}

export function sanitizeCacheStats() {
  return {
    entries: cache.size,
    bytes: cacheBytes,
    maxBytes: MAX_BYTES,
    keyBytes: cacheKeyBytes,
    maxKeyBytes: MAX_KEY_BYTES,
    hits,
    misses,
  };
}
