import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LazyConfigYamlEditor } from './LazyConfigYamlEditor';
import { currentAddress, subscribe } from '../editor/popup/popupBus';
import type { Diagram, Options } from '../types';

// @grafana/ui reads matchMedia (uPlot) and localStorage (logger) when it loads. This jsdom setup has neither.
vi.hoisted(() => {
  if (!window.localStorage) {
    const store = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
  }
  window.matchMedia =
    window.matchMedia ?? ((() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never);
});

// The YAML editor loads Monaco: a plain element stands in for it. A test sets `chunk.error` to make it throw.
const chunk = vi.hoisted(() => ({ error: undefined as Error | undefined }));
vi.mock('./ConfigYamlEditor', () => ({
  default: () => {
    if (chunk.error) {
      throw chunk.error;
    }
    return <div data-testid="yaml-editor" />;
  },
}));

const diagram: Diagram = { xml: '<mxfile/>', svg: '<svg/>', hash: 'abc', updatedAt: '2026-10-17T00:00:00Z' };

function renderEditor(options: Partial<Options>) {
  const props = {
    value: undefined,
    onChange: vi.fn(),
    context: { data: [], options },
    item: {},
  } as unknown as React.ComponentProps<typeof LazyConfigYamlEditor>;
  return render(<LazyConfigYamlEditor {...props} />);
}

describe('Bindings option: Edit bindings button', () => {
  const button = () => screen.getByTestId('dmap-edit-bindings-option') as HTMLButtonElement;

  it('stands above the YAML editor', async () => {
    renderEditor({ diagram });
    const yaml = await screen.findByTestId('yaml-editor');
    expect(button().textContent).toBe('Edit bindings');
    expect(button().compareDocumentPosition(yaml) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is disabled without a diagram', () => {
    renderEditor({});
    expect(button().disabled).toBe(true);
  });

  it('names the reason when no panel editor listens', async () => {
    renderEditor({ diagram });
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    expect((await screen.findAllByText('Open the panel editor first')).length).toBeGreaterThan(0);
  });

  it('opens the popup of the panel that listens', () => {
    const open = vi.fn();
    const unsubscribe = subscribe(currentAddress(), open);
    renderEditor({ diagram });
    fireEvent.click(button());
    unsubscribe();
    expect(open).toHaveBeenCalledWith({ kind: 'none' });
    expect(screen.queryByText('Open the panel editor first')).toBeNull();
  });
});

describe('Bindings option: the YAML editor chunk', () => {
  afterEach(() => {
    chunk.error = undefined;
    vi.restoreAllMocks();
  });

  it('shows the error of the editor, not the network message, when the editor throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chunk.error = new TypeError('doc.contents is undefined');
    renderEditor({ diagram });
    expect(await screen.findByText('The editor hit an error: doc.contents is undefined')).toBeTruthy();
    expect(screen.getByText('The YAML editor stopped')).toBeTruthy();
    expect(screen.queryByText('The YAML editor could not load')).toBeNull();
    expect(screen.queryByText(/Check the network/)).toBeNull();
    // the button above the editor stays, and Retry renders the editor again
    expect(screen.getByTestId('dmap-edit-bindings-option')).toBeTruthy();
    chunk.error = undefined;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('yaml-editor')).toBeTruthy();
  });

  it('shows the network message when the files of the chunk did not load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chunk.error = Object.assign(new Error('Loading chunk config-yaml-editor failed.'), { name: 'ChunkLoadError' });
    renderEditor({ diagram });
    expect(await screen.findByText('The YAML editor could not load')).toBeTruthy();
    expect(screen.getByText(/Check the network/)).toBeTruthy();
    expect(screen.queryByText(/The editor hit an error/)).toBeNull();
  });
});
