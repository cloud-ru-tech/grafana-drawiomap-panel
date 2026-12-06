import { useEffect } from 'react';
import type { Monaco, MonacoEditor } from '@grafana/ui';

export interface EditorInstance {
  editor: MonacoEditor;
  monaco: Monaco;
}

/** A marker with no Monaco types: `blocks` is true when the error stops the save. */
export interface Mark {
  blocks: boolean;
  message: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export function useYamlMarkers(instance: EditorInstance | undefined, owner: string, marks: Mark[]) {
  useEffect(() => {
    const model = instance?.editor.getModel();
    if (!instance || !model) {
      return;
    }
    const severity = instance.monaco.MarkerSeverity;
    instance.monaco.editor.setModelMarkers(
      model,
      owner,
      marks.map(({ blocks, ...mark }) => ({ ...mark, severity: blocks ? severity.Error : severity.Warning }))
    );
  }, [instance, owner, marks]);
}
