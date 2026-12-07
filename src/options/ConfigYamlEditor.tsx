import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StandardEditorProps } from '@grafana/data';
import { CodeEditor, type Monaco, type MonacoEditor } from '@grafana/ui';
import { configUpdate, sortedJson } from '../config/storedConfig';
import { readConfigText, toYaml } from '../problems/configText';
import type { Options } from '../types';
import { StarterNotice, starterText } from '../editor/StarterNotice';
import { useYamlMarkers, type EditorInstance } from '../editor/useYamlMarkers';

type Props = StandardEditorProps<unknown, Record<string, never>, Options>;

const OWNER = 'drawiomap-config';

/** The refIds of the returned frames: the options pane gets no targets from Grafana. */
const framesRefIds = (frames: Array<{ refId?: string }>): string[] => [
  ...new Set(frames.map((f) => f.refId).filter((r): r is string => !!r)),
];

/**
 * The `config` option as YAML (spec 5.0). The box shows the stored JSON as YAML. Each edit parses the YAML once and
 * validates it (`readConfigText`). The errors show as Monaco markers. When the YAML parses and the envelope is valid,
 * the editor stores the JSON, with `undefined` for each removed key (see `configUpdate`). Else the text stays in the
 * box and nothing is stored.
 */
export default function ConfigYamlEditor({ value, onChange, context }: Props) {
  const [text, setText] = useState(() => toYaml(value));
  /** The read of the text in the box: the markers, the JSON to store and the empty state come from one parse. */
  const [read, setRead] = useState(() => readConfigText(text));
  /** True after an edit that was not stored. */
  const [unsaved, setUnsaved] = useState(false);
  const [instance, setInstance] = useState<EditorInstance>();
  /** The text in the box: the editor sends a change event for the text that this component sets. */
  const textRef = useRef(text);
  /**
   * The stored value that the text gives. A new value from outside writes the text again. The Grafana options merge
   * can change the key order of the stored value, so the compare ignores the key order.
   */
  const savedRef = useRef(value);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (sortedJson(value) === sortedJson(savedRef.current)) {
      return;
    }
    savedRef.current = value;
    textRef.current = toYaml(value);
    setText(textRef.current);
    setRead(readConfigText(textRef.current));
    setUnsaved(false);
  }, [value]);

  useYamlMarkers(instance, OWNER, read.marks);

  const onEdit = useCallback((next: string) => {
    if (next === textRef.current) {
      return;
    }
    textRef.current = next;
    setText(next);
    const checked = readConfigText(next);
    setRead(checked);
    setUnsaved(!('json' in checked));
    if ('json' in checked) {
      const update = configUpdate(savedRef.current, checked.json);
      savedRef.current = checked.json;
      onChangeRef.current(update);
    }
  }, []);

  const onEditorDidMount = useCallback((editor: MonacoEditor, monaco: Monaco) => setInstance({ editor, monaco }), []);

  const diagram = context.options?.diagram;
  const insertStarter = () => {
    if (diagram) {
      onEdit(starterText(diagram, framesRefIds(context.data ?? []), false));
    }
  };

  return (
    <div>
      {read.empty && diagram?.svg ? <StarterNotice onInsert={insertStarter} framesOnly /> : null}
      <CodeEditor
        value={text}
        language="yaml"
        height={400}
        showLineNumbers
        showMiniMap={false}
        onChange={onEdit}
        onEditorDidMount={onEditorDidMount}
      />
      {unsaved && (
        <div role="status">Not saved. Correct the marked errors. The panel uses the last saved configuration.</div>
      )}
    </div>
  );
}
