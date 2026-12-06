import React from 'react';
import { vi } from 'vitest';

// Test code only: no production module imports this file. src/layerOrder.test.ts skips the *testKit files, and
// src/viewChunk.test.ts fails when module.ts reaches a file under editor/ with a static import.

/** A position of Monaco: line and column from 1. */
export interface Position {
  lineNumber: number;
  column: number;
}

/** A marker of Monaco (`IMarkerData`): the parts that the editors set. */
export interface FakeMarker {
  severity: number;
  message: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

interface CursorEvent {
  position: Position;
  source: string;
}

interface Provider {
  provideCompletionItems: (model: unknown, position: Position) => { suggestions: unknown[] };
}

interface HoverProvider {
  provideHover: (model: unknown, position: Position) => unknown;
}

/**
 * A fake Monaco for the component tests of the code editors (the split editor and the YAML option). The Grafana
 * `CodeEditor` loads Monaco; the fake is a text area with the same props, a model that follows the text, cursor
 * events, markers and Monaco providers. Give `CodeEditor` to the mock of `@grafana/ui`. Real Monaco hit-testing stays
 * in Playwright.
 */
export function createFakeMonaco() {
  const fake = {
    text: '',
    /** The text area of the code box: the DOM node of the editor. */
    dom: null as HTMLTextAreaElement | null,
    cursor: new Set<(event: CursorEvent) => void>(),
    providers: [] as Array<{ language: string; provider: Provider; dispose: ReturnType<typeof vi.fn> }>,
    hovers: [] as Array<{ language: string; provider: HoverProvider; dispose: ReturnType<typeof vi.fn> }>,
    setModelMarkers: vi.fn<(model: unknown, owner: string, markers: FakeMarker[]) => void>(),
    model: {
      id: 'fake-model-1',
      getValue: () => fake.text,
      getOffsetAt({ lineNumber, column }: Position) {
        const lines = fake.text.split('\n');
        return lines.slice(0, lineNumber - 1).reduce((sum, line) => sum + line.length + 1, 0) + column - 1;
      },
      getPositionAt(offset: number): Position {
        const before = fake.text.slice(0, offset).split('\n');
        return { lineNumber: before.length, column: before[before.length - 1].length + 1 };
      },
    },
    editor: {
      getModel: () => fake.model,
      getDomNode: () => fake.dom,
      onDidChangeCursorPosition(listener: (event: CursorEvent) => void) {
        fake.cursor.add(listener);
        return { dispose: () => fake.cursor.delete(listener) };
      },
      setPosition: vi.fn((position: Position, source = 'api') => fake.fire(position, source)),
      revealLineInCenter: vi.fn(),
      focus: vi.fn(),
    },
    monaco: {
      editor: { setModelMarkers: (...args: unknown[]) => fake.setModelMarkers(...(args as [never, never, never])) },
      MarkerSeverity: { Error: 8, Warning: 4 },
      languages: {
        CompletionItemKind: { Property: 9, Class: 5, Value: 13, Field: 3, Variable: 4, Constant: 14 },
        registerCompletionItemProvider: (language: string, provider: Provider) => {
          const dispose = vi.fn();
          fake.providers.push({ language, provider, dispose });
          return { dispose };
        },
        registerHoverProvider: (language: string, provider: HoverProvider) => {
          const dispose = vi.fn();
          fake.hovers.push({ language, provider, dispose });
          return { dispose };
        },
      },
    },
    /** Ctrl+S in the code box. */
    save: () => {},
    /** Sends a cursor event, as a click or a key in the code box does. */
    fire(position: Position, source = 'mouse') {
      for (const listener of [...fake.cursor]) {
        listener({ position, source });
      }
    },
    /** Moves the cursor of the user to an offset of the text. */
    moveTo(offset: number) {
      fake.fire(fake.model.getPositionAt(offset));
    },
    reset() {
      fake.text = '';
      fake.cursor.clear();
      fake.providers.length = 0;
      fake.hovers.length = 0;
      fake.setModelMarkers.mockClear();
      fake.editor.setPosition.mockClear();
      fake.editor.revealLineInCenter.mockClear();
      fake.editor.focus.mockClear();
    },
  };

  function CodeEditor(props: {
    value: string;
    language: string;
    onChange?: (text: string) => void;
    onBlur?: (text: string) => void;
    onSave?: (text: string) => void;
    onEditorDidMount?: (editor: unknown, monaco: unknown) => void;
  }) {
    fake.text = props.value;
    const { onEditorDidMount } = props;
    // Ctrl+S in Grafana calls `onSave` with the text of the editor.
    fake.save = () => props.onSave?.(fake.text);
    // Grafana calls the mount callback once, after Monaco loads.
    const mounted = React.useRef(false);
    React.useEffect(() => {
      if (!mounted.current) {
        mounted.current = true;
        onEditorDidMount?.(fake.editor, fake.monaco);
      }
    }, [onEditorDidMount]);
    return (
      <textarea
        ref={(el) => {
          fake.dom = el;
        }}
        data-testid="code-editor"
        data-language={props.language}
        value={props.value}
        onChange={(e) => {
          fake.text = e.target.value;
          props.onChange?.(e.target.value);
        }}
        onBlur={() => props.onBlur?.(fake.text)}
      />
    );
  }
  return { fake, CodeEditor };
}
