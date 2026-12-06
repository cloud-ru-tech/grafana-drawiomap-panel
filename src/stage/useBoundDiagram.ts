import { useMemo, useState } from 'react';
import { LoadingState, type PanelData } from '@grafana/data';
import { bindV4, statusViewOf, type BindResultV4, type PatchV4 } from '../binding/bindV4';
import type { CardContextV4 } from '../interact/cardModel';
import { validateConfig } from '../model/validate';
import type { BindContext, CellIndex } from '../types';
import { useStaleStatusV4 } from '../visuals/useSampleStale';

export interface BoundDiagramInputs {
  index: CellIndex;
  /** The diagram XML: its drawn ends take precedence over the export-time portograph ends. */
  xml: string | undefined;
  /** `Options.config`, as saved */
  config: unknown;
  data: PanelData;
  bindContext: BindContext;
  /** Panel edit: card rows show setup details; view mode hides setup internals. */
  editing?: boolean;
}

export interface BoundDiagram {
  validated: ReturnType<typeof validateConfig>;
  /** The bind. It takes no clock: the report reads it, because no report entry holds a stale state. */
  bound: BindResultV4;
  /** The patches at the current clock: a status after its deadline is stale (spec 3.5). */
  patches: Map<string, PatchV4>;
  /** The inputs of the cards and the chart regions. */
  cardContext: CardContextV4;
}

/**
 * RefIds that have completed at least one load (`Done`, `Streaming`, or `Error`). Keeping these lets a later refresh
 * preserve a previous empty result instead of flickering to `loading`, while an unsettled refId on a partial first load
 * still reads as `loading`.
 */
function settledRefIds(data: PanelData): string[] {
  if (data.state !== LoadingState.Done && data.state !== LoadingState.Streaming && data.state !== LoadingState.Error) {
    return [];
  }
  if (data.request) {
    return data.request.targets.map((t) => t.refId).filter((refId): refId is string => Boolean(refId));
  }
  const refs: string[] = [];
  for (const frame of data.series) {
    if (frame.refId) {
      refs.push(frame.refId);
    }
  }
  // Grafana 12.3 and 12.4 still set only the deprecated `error` for some request failures.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  for (const err of [...(data.errors ?? []), ...(data.error ? [data.error] : [])]) {
    if (err.refId) {
      refs.push(err.refId);
    }
  }
  return refs;
}

/**
 * Updates the settled set for `data`: drops refIds removed from `data.request.targets` so a removed and re-added query
 * counts as a first load again, and adds refIds settled by `Done`, `Streaming`, or `Error`. Returns `settled` unchanged
 * when its membership does not change.
 */
function updateSettled(settled: ReadonlySet<string>, data: PanelData): ReadonlySet<string> {
  const currentTargets = data.request
    ? new Set(data.request.targets.map((t) => t.refId).filter((refId): refId is string => Boolean(refId)))
    : undefined;
  const incoming = settledRefIds(data);
  const dropped = currentTargets ? [...settled].some((refId) => !currentTargets.has(refId)) : false;
  const added = incoming.some((refId) => !settled.has(refId));
  if (!dropped && !added) {
    return settled;
  }
  const next = new Set<string>();
  for (const refId of settled) {
    if (!currentTargets || currentTargets.has(refId)) {
      next.add(refId);
    }
  }
  for (const refId of incoming) {
    next.add(refId);
  }
  return next;
}

/**
 * The v4 bind pipeline of the panel (spec 3.2): the validation of the config, the bind of the panel data and the
 * stale pass at the clock. A tick of the clock runs the stale pass over the patches, never the bind. The painter, the
 * problem list and the legend read `statusView`, so it follows the stale status.
 */
export function useBoundDiagram(inputs: BoundDiagramInputs): BoundDiagram {
  const { index, xml, config, data, bindContext, editing = false } = inputs;
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set(settledRefIds(data)));
  const activeSettled = updateSettled(settled, data);
  if (activeSettled !== settled) {
    setSettled(activeSettled);
  }
  const validated = useMemo(() => validateConfig(config), [config]);
  const bound = useMemo(
    () => bindV4({ index, xml, validated, data, ctx: bindContext, settled: activeSettled }),
    [index, xml, validated, data, bindContext, activeSettled]
  );
  // the stale pass keeps each patch, or gives a copy with the stale status: the rows of the patch stay
  const stale = useStaleStatusV4(bound.patches) as Map<string, PatchV4>;
  const patches = useMemo(() => {
    if (stale === bound.patches) {
      return bound.patches;
    }
    const shown = new Map(stale);
    for (const [id, patch] of stale) {
      if (patch !== bound.patches.get(id) && patch.statusV4) {
        shown.set(id, { ...patch, statusView: statusViewOf(patch.statusV4) });
      }
    }
    return shown;
  }, [stale, bound.patches]);
  const { theme, replaceVariables, fieldThresholds } = bindContext;
  const cardContext = useMemo(
    (): CardContextV4 => ({
      theme,
      replaceVariables,
      fieldThresholds,
      index,
      xml,
      validated,
      data,
      settled: activeSettled,
      editing,
    }),
    [theme, replaceVariables, fieldThresholds, index, xml, validated, data, activeSettled, editing]
  );
  return { validated, bound, patches, cardContext };
}

export { reportLine } from './reportView';
