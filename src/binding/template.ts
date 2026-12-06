import type { Labels, ScopedVars } from '@grafana/data';
import { isAllowedUrl } from './url';

/** A mark that no variable syntax of replaceVariables reads: no `\w`, no `{`, no `[`. */
const BREAK = '\uE001';
/**
 * The `encode` of a value that goes through replaceVariables afterwards: a BREAK after each "$" and "[" of the
 * value, so that no `$name`, `${name}` or `[[name]]` starts in it, and a BREAK at each end, so that the text around
 * the placeholder cannot join the value into one (`$si${key}`, `[[${key}]]`). See unshield.
 */
export const shield = (v: string): string => `${BREAK}${v.replace(/[$[]/g, (c) => c + BREAK)}${BREAK}`;
/** Removes the marks of shield, after replaceVariables. A U+E001 that the text has of its own goes too. */
export const unshield = (v: string): string => v.replaceAll(BREAK, '');

/**
 * The scope of a template (spec 3.3). `attr` reads a cell attribute; `${id}` reads the attribute `id`, the
 * draw.io cell id. `from` and `to` read the cells at the edge ends. `labels` and `value` are set only when the
 * status use of the cell selects exactly one series.
 */
export interface TemplateScope {
  attr: (n: string) => string | undefined;
  from?: (n: string) => string | undefined;
  to?: (n: string) => string | undefined;
  labels?: Labels;
  value?: string;
}

/** A `${` and the text up to the next `}`. Group 2 is empty when no `}` closes it. */
const DOLLAR_BRACE = /\$\{([^}]*)(\})?/g;
/** A cell attribute name, with "-" (spec 3.3). A dot reads as part of the name, so `${cell.key}` is one attribute. */
const NAME = '[A-Za-z_][A-Za-z0-9_-]*(?:\\.[A-Za-z_][A-Za-z0-9_-]*)*';
const SCOPE_PLACEHOLDER = new RegExp(`^(?:(from|to|labels)\\.(${NAME})|(${NAME}))$`);
/** `${<name>:<format>}`: a dashboard variable with a Grafana variable format (A17). The panel does not check the id. */
const VARIABLE_PLACEHOLDER = /^[A-Za-z_]\w*:.+$/;
/**
 * A dashboard variable with no format, as replaceVariables reads it: `$<name>` or the old form `[[<name>]]`. The first
 * branch takes a complete `${…}`, so that a `$` in its format (`${__from:date:YYYY[$USD]MM}`) is not read.
 */
const BARE_VARIABLE = /\$\{[^}]*\}|\$(\w+)|\[\[(\w+?)\]\]/g;

export const BAD_PLACEHOLDER_MESSAGE =
  'Write ${attr} for a cell attribute, or $var / ${var:format} for a dashboard variable.';
export const METADATA_VARIABLE_MESSAGE = 'A metadata text cannot read a dashboard variable.';

/** One `${…}` of a text: a cell attribute, an edge end attribute, a status label, the value, a variable or bad. */
export type Placeholder =
  { kind: 'attr' | 'from' | 'to' | 'labels'; name: string } | { kind: 'value' | 'variable' | 'bad' };
/** A part of a text: literal text, or one `${…}` with its source text. */
export type TemplatePart = string | { placeholder: Placeholder; source: string };

function classify(inner: string, closed: boolean): Placeholder {
  if (!closed) {
    return { kind: 'bad' };
  }
  const m = SCOPE_PLACEHOLDER.exec(inner);
  if (m) {
    if (m[3] !== undefined) {
      return m[3] === 'value' ? { kind: 'value' } : { kind: 'attr', name: m[3] };
    }
    return { kind: m[1] as 'from' | 'to' | 'labels', name: m[2] };
  }
  return VARIABLE_PLACEHOLDER.test(inner) ? { kind: 'variable' } : { kind: 'bad' };
}

/**
 * The one placeholder scanner of the panel (spec 2.4 step 3, 3.3): the literal text and the `${…}` of a text, in
 * order. A `${` takes the text up to the next `}`; with no `}` it is `bad` and takes the rest of the text. A `$` that
 * starts no `${` is literal text. The matchers and the templates read placeholders only through this function.
 */
export function scanPlaceholders(text: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let offset = 0;
  for (const m of text.matchAll(DOLLAR_BRACE)) {
    if (m.index > offset) {
      parts.push(text.slice(offset, m.index));
    }
    parts.push({ placeholder: classify(m[1], m[2] !== undefined), source: m[0] });
    offset = m.index + m[0].length;
  }
  if (offset < text.length || parts.length === 0) {
    parts.push(text.slice(offset));
  }
  return parts;
}

/**
 * The `schema` messages of a template (spec 3.3): a `${` that starts no known form, and a dashboard variable
 * `${<name>:<format>}` in a metadata text, which does not go through replaceVariables.
 */
export function checkTemplate(text: string, place: 'url' | 'title' | 'metadata'): Array<{ message: string }> {
  const out: Array<{ message: string }> = [];
  for (const part of scanPlaceholders(text)) {
    const p = typeof part === 'string' ? undefined : part.placeholder;
    if (p?.kind === 'bad') {
      out.push({ message: BAD_PLACEHOLDER_MESSAGE });
    } else if (p?.kind === 'variable' && place === 'metadata') {
      out.push({ message: METADATA_VARIABLE_MESSAGE });
    }
  }
  return out;
}

/**
 * Replaces the placeholders of the scope (spec 3.3). `missing` holds the attributes that the cell or an edge end
 * does not have (`port`, `from.key`): the `missing-attr` entries. `unresolved` holds `labels.x` and `value` when the
 * scope has no single status series: the `template-unresolved` entries. The function keeps a placeholder that it
 * does not replace, a dashboard variable (`$var`, `$__name`, `${var:format}`) and a bad `${` as they are.
 * `encode` applies to each substituted value only. A label that the one status series does not have gives "", as in
 * PromQL.
 */
export function resolveTemplate(
  text: string,
  scope: TemplateScope,
  encode: (v: string) => string = (v) => v
): { text: string; missing: string[]; unresolved: string[] } {
  const missing = new Set<string>();
  const unresolved = new Set<string>();
  const substitute = (p: Placeholder, whole: string): string => {
    switch (p.kind) {
      case 'variable':
      case 'bad':
        return whole;
      case 'value':
        if (scope.value === undefined) {
          unresolved.add('value');
          return whole;
        }
        return encode(scope.value);
      case 'labels':
        if (scope.labels === undefined) {
          unresolved.add(`labels.${p.name}`);
          return whole;
        }
        // a label that the series does not have is "", also a name of the prototype (constructor, toString)
        return encode(Object.hasOwn(scope.labels, p.name) ? scope.labels[p.name] : '');
      default: {
        const v = p.kind === 'attr' ? scope.attr(p.name) : scope[p.kind]?.(p.name);
        if (v === undefined) {
          missing.add(p.kind === 'attr' ? p.name : `${p.kind}.${p.name}`);
          return whole;
        }
        return encode(v);
      }
    }
  };
  const out = scanPlaceholders(text)
    .map((part) => (typeof part === 'string' ? part : substitute(part.placeholder, part.source)))
    .join('');
  return { text: out, missing: [...missing], unresolved: [...unresolved] };
}

/**
 * Step 2 of the URL order (spec 3.3): writes each bare ordinary dashboard variable `$<name>` as
 * `${<name>:percentencode}`, so that its value cannot change the query structure. The old form `[[<name>]]` gets the
 * same change. A `$__<name>` stays raw (`$__url_time_range` gives `from=…&to=…`), and a `${<name>:<format>}` keeps
 * its format.
 */
export function formatBareVariables(url: string): string {
  return url.replace(BARE_VARIABLE, (whole, bare: string | undefined, old: string | undefined) => {
    const name = bare ?? old;
    return name === undefined || name.startsWith('__') ? whole : `\${${name}:percentencode}`;
  });
}

/** A resolved URL or title, with what the cell could not fill. */
export interface ResolvedLink {
  /** The final text. Null when the panel does not show the item. */
  text: string | null;
  /** the attributes that the cell or an edge end does not have: the `missing-attr` entries */
  missing: string[];
  /** `labels.x` and `value` with no single status series: the `template-unresolved` entries */
  unresolved: string[];
}

/**
 * A URL or a title of a cell, resolved in one substitution (spec 3.3, A17). The bind reads the text and the
 * diagnostics from the same pass.
 *
 * - A URL: the scope placeholders with shield(encodeURIComponent(value)), the bare dashboard variables as
 *   `${name:percentencode}`, replaceVariables, unshield, then `isAllowedUrl` on the final text.
 * - A title (urlTitle, a drilldown label) is text: the scope placeholders with shield(value), replaceVariables, then
 *   unshield. No encoding and no format step.
 *
 * The encode ends in shield, so that neither a value nor the text around it (`$${key}`, `[[${key}]]`) gives a
 * dashboard variable. The text is null for a schema error, for a placeholder that the cell cannot fill, and for a URL
 * that `isAllowedUrl` refuses.
 */
export function resolveLink(
  text: string,
  place: 'url' | 'title',
  scope: TemplateScope,
  replaceVariables: (s: string, v?: ScopedVars) => string
): ResolvedLink {
  const encode = place === 'url' ? (v: string) => shield(encodeURIComponent(v)) : shield;
  const { text: filled, missing, unresolved } = resolveTemplate(text, scope, encode);
  if (missing.length > 0 || unresolved.length > 0 || checkTemplate(text, place).length > 0) {
    return { text: null, missing, unresolved };
  }
  if (place === 'title') {
    return { text: unshield(replaceVariables(filled)), missing, unresolved };
  }
  const href = unshield(replaceVariables(formatBareVariables(filled)));
  return { text: isAllowedUrl(href) ? href : null, missing, unresolved };
}
