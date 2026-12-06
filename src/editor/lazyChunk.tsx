import React, { Component, Suspense, useState, type ComponentType, type ReactNode } from 'react';

/** Why a lazy component shows its error state. */
export interface LazyFailure {
  /** true: the files of the chunk did not load (the network, a missing file). false: the component threw an error. */
  load: boolean;
  /** The message of the error; empty when the thrown value has none. */
  message: string;
}

export interface LazyChunkProps<P extends object> {
  /** Imports the chunk with the component. */
  load: () => Promise<{ default: ComponentType<P> }>;
  props: P;
  /** Shows while the chunk loads. */
  fallback: ReactNode;
  /**
   * Shows when the chunk did not load or the component threw an error. `failure` tells the two apart: only a failed
   * load is a problem of the network. retry loads the chunk and renders the component again.
   */
  failed: (retry: () => void, failure: LazyFailure) => ReactNode;
}

/**
 * True for the error of a chunk that did not load: webpack rejects the import with a `ChunkLoadError` ("Loading chunk
 * … failed", "Loading CSS chunk … failed"). Any other error comes from the code of the chunk.
 */
export function isChunkLoadError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'ChunkLoadError' || /Loading (CSS )?chunk/i.test(error.message));
}

const failureOf = (error: unknown): LazyFailure => ({
  load: isChunkLoadError(error),
  message: error instanceof Error ? error.message : typeof error === 'string' ? error : '',
});

class LoadBoundary extends Component<
  { children: ReactNode; failed: LazyChunkProps<object>['failed']; onRetry: () => void },
  { failure: LazyFailure | null }
> {
  state = { failure: null };
  static getDerivedStateFromError(error: unknown) {
    return { failure: failureOf(error) };
  }
  render() {
    const { failure } = this.state;
    if (!failure) {
      return this.props.children;
    }
    return this.props.failed(() => {
      this.setState({ failure: null });
      this.props.onRetry();
    }, failure);
  }
}

/**
 * A component of a lazy chunk (the bindings popup, the option editors, the YAML editor). View mode never loads these
 * chunks. React keeps a rejected load, so a retry makes a new lazy component.
 */
export function LazyChunk<P extends object>({ load, props, fallback, failed }: LazyChunkProps<P>) {
  // The lazy type has no ref in P: the plain component type lets the props through.
  const lazy = () => React.lazy(load) as unknown as ComponentType<P>;
  const [Loaded, setLoaded] = useState(lazy);
  return (
    <LoadBoundary failed={failed} onRetry={() => setLoaded(lazy)}>
      <Suspense fallback={fallback}>
        <Loaded {...props} />
      </Suspense>
    </LoadBoundary>
  );
}
