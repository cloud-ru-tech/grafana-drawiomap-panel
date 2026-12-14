import React, { type ComponentProps, type ComponentType } from 'react';
import { Alert, Button, Spinner } from '@grafana/ui';
import { LazyChunk } from '../components/lazyChunk';

type Editors = typeof import('./editors');

const chunk = () => import(/* webpackChunkName: "option-editors" */ './editors');

/**
 * A custom option editor from the option-editors chunk. The options pane renders only in panel edit, so view mode
 * does not load the editors, the draw.io modal or the YAML editor shell. While the chunk loads, the option shows a
 * spinner. A failed load shows a message about the network with a Retry button; an error of the editor shows the
 * error.
 */
function lazyEditor<K extends keyof Editors>(name: K): Editors[K] {
  type Props = ComponentProps<Editors[K]>;
  const load = () => chunk().then((m) => ({ default: m[name] as ComponentType<Props> }));
  function LazyEditor(props: Props) {
    return (
      <LazyChunk
        load={load}
        props={props}
        fallback={
          <div role="status" aria-label="Loading the option editor">
            <Spinner inline />
          </div>
        }
        failed={(retry, failure) => (
          <Alert
            title={failure.load ? 'The option editor could not load' : 'The option editor stopped'}
            severity="error"
          >
            {failure.load ? (
              <p>The editor files did not load. Check the network, then try again.</p>
            ) : (
              // an error of the editor code: the network is not the cause
              <p>The editor hit an error: {failure.message || 'no message'}</p>
            )}
            <Button variant="secondary" onClick={retry}>
              Retry
            </Button>
          </Alert>
        )}
      />
    );
  }
  LazyEditor.displayName = `Lazy(${name})`;
  return LazyEditor as unknown as Editors[K];
}

export const DiagramEditor = lazyEditor('DiagramEditor');
export const IconRadioEditor = lazyEditor('IconRadioEditor');
export const ConfigYamlEditor = lazyEditor('LazyConfigYamlEditor');
export const WidthTiersEditor = lazyEditor('WidthTiersEditor');
export const HighlightByEditor = lazyEditor('HighlightByEditor');
