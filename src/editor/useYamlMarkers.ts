import { useEffect } from 'react';
import type { Monaco, MonacoEditor } from '@grafana/ui';
import type { Mark } from '../problems/configText';

export interface EditorInstance {
  editor: MonacoEditor;
  monaco: Monaco;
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
