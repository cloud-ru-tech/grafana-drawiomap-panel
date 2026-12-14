import React, { useMemo, useState } from 'react';
import type { StandardEditorProps } from '@grafana/data';
import { Field, MultiCombobox } from '@grafana/ui';
import { attrNameProblem, canonicalAttrName } from '../config/cellAttrNames';
import { highlightEntries, isCanvasCell, parseHighlightEntry } from '../legend/highlightBy';
import type { Options } from '../types';

const DRAWN = 'rect, path, ellipse, circle, polygon, polyline, line, image, text, foreignObject';

/**
 * The attribute names of a diagram SVG that the **Highlight by** control can use, in lower case, sorted: the names
 * of the cells that can carry a value (not the root, a layer or the portograph canvas: `isCanvasCell`) that are
 * valid entries (`parseHighlightEntry`: no reserved name, no `__proto__`) and have a value that is not empty.
 */
export function diagramAttrNames(svg: string | undefined): string[] {
  if (!svg) {
    return [];
  }
  // an inert template: the HTML parser reads the SVG as the stage does (mountSvg), and runs and loads nothing
  const tpl = document.createElement('template');
  tpl.innerHTML = svg;
  const names = new Set<string>();
  for (const cell of tpl.content.querySelectorAll('g[data-cell-id]')) {
    const above = cell.parentElement?.closest('[data-cell-id]')?.getAttribute('data-cell-id') ?? undefined;
    const draws = () => Array.from(cell.querySelectorAll(DRAWN)).some((el) => el.closest('[data-cell-id]') === cell);
    if (isCanvasCell(cell.getAttribute('data-cell-id')!, above, draws)) {
      continue;
    }
    for (const attr of Array.from(cell.attributes)) {
      const name = attr.name.startsWith('data-meta-') ? attr.name.slice('data-meta-'.length) : '';
      // an empty value is no value (buildHighlightGroups): a name with only empty values gives no choice
      if (name && attr.value !== '' && parseHighlightEntry(name)?.path.length === 1) {
        names.add(canonicalAttrName(name));
      }
    }
  }
  return [...names].sort();
}

/** Why an entry is not valid: the problem of its first bad name, with the name only when the entry is a path. */
function entryProblem(raw: string): string {
  const parts = raw.split('/');
  for (const part of parts) {
    const name = canonicalAttrName(part.trim());
    const problem = name ? attrNameProblem(name) : 'Enter a name before and after each /.';
    if (problem) {
      return name && parts.length > 1 ? `${name}: ${problem}` : problem;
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
 * names of the current diagram (`diagramAttrNames`); a typed text is an entry too (`site/room/rack`). A text that is
 * not a valid entry shows its problem and is not saved; the problem goes when the input changes.
 */
export function HighlightByEditor({
  id,
  item,
  value,
  onChange,
  context,
}: StandardEditorProps<string[], unknown, Options>) {
  const entries = highlightEntries(value);
  const svg = context.options?.diagram?.svg;
  const names = useMemo(() => diagramAttrNames(svg), [svg]);
  const [error, setError] = useState<string | undefined>(undefined);
  const nameId = `${id ?? 'option-highlight-by'}-name`;
  const options = useMemo(
    () => [...new Set([...entries, ...names])].map((name) => ({ value: name, label: name })),
    [entries, names]
  );
  return (
    <>
      {/* aria-labelledby reads a hidden element too: this name is for the accessibility tree only */}
      <span id={nameId} hidden>
        {item?.name ?? 'Highlight by'}
      </span>
      {/* A new text in the input ends the problem of the last entry (the input event of the combobox reaches the Field). */}
      <Field invalid={!!error} error={error} onInput={() => setError(undefined)}>
        <MultiCombobox<string>
          // The label of the options pane names the input by this id. Grafana 12.3 does not put the id on the input:
          // the hidden name below names it there.
          id={id}
          aria-labelledby={nameId}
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
    </>
  );
}
