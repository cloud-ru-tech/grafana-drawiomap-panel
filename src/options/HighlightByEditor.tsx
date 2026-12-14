import React, { useMemo, useState } from 'react';
import type { StandardEditorProps } from '@grafana/data';
import { Field, MultiCombobox } from '@grafana/ui';
import { attrNameProblem, canonicalAttrName, isReservedAttr } from '../config/cellAttrNames';
import { highlightEntries, parseHighlightEntry } from '../legend/highlightBy';
import type { Options } from '../types';

const META_NAME = /\sdata-meta-([A-Za-z_][A-Za-z0-9_-]*)=/g;

/** The cell attribute names of a sanitised diagram SVG that are not reserved, in lower case, sorted. */
export function diagramAttrNames(svg: string | undefined): string[] {
  const names = new Set<string>();
  for (const match of svg?.matchAll(META_NAME) ?? []) {
    const name = canonicalAttrName(match[1]);
    if (!isReservedAttr(name)) {
      names.add(name);
    }
  }
  return [...names].sort();
}

/** Why an entry is not valid: the problem of its first bad name. */
function entryProblem(raw: string): string {
  for (const part of raw.split('/')) {
    const name = canonicalAttrName(part.trim());
    const problem = name ? attrNameProblem(name) : 'Enter a name before and after each /.';
    if (problem) {
      return name ? `${name}: ${problem}` : problem;
    }
  }
  return 'Enter a name.';
}

/** The entries to save for the chosen texts, in their order, canonical and once each; or the problem of the first bad one. */
export function nextEntries(texts: readonly string[]): { entries: string[] } | { error: string } {
  const entries: string[] = [];
  for (const raw of texts) {
    const entry = parseHighlightEntry(raw);
    if (!entry) {
      return { error: `"${raw.trim()}": ${entryProblem(raw)}` };
    }
    if (!entries.includes(entry.text)) {
      entries.push(entry.text);
    }
  }
  return { entries };
}

/**
 * The **Highlight by** option: an ordered list of attribute names and scoped paths. The list offers the attribute
 * names of the current diagram; a typed text is an entry too (`site/room/rack`). A text that is not a valid entry
 * shows its problem and is not saved.
 */
export function HighlightByEditor({ value, onChange, context }: StandardEditorProps<string[], unknown, Options>) {
  const entries = highlightEntries(value);
  const svg = context.options?.diagram?.svg;
  const names = useMemo(() => diagramAttrNames(svg), [svg]);
  const [error, setError] = useState<string | undefined>(undefined);
  const options = useMemo(
    () => [...new Set([...entries, ...names])].map((name) => ({ value: name, label: name })),
    [entries, names]
  );
  return (
    <Field invalid={!!error} error={error}>
      <MultiCombobox<string>
        options={options}
        value={[...entries]}
        createCustomValue
        placeholder={names.length ? 'Choose or type an attribute, or a path: site/room/rack' : 'Type an attribute'}
        onChange={(chosen) => {
          const next = nextEntries(chosen.map((o) => o.value));
          if ('error' in next) {
            setError(next.error);
            return;
          }
          setError(undefined);
          onChange(next.entries);
        }}
      />
    </Field>
  );
}
