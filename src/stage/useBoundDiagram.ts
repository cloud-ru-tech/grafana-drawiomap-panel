import { useMemo, useState } from 'react';
import type { PanelData } from '@grafana/data';
import { bind, patchesOf, type BindResult } from '../binding/bind';
import type { CardContext } from '../binding/context';
import { atClock } from '../binding/freshness';
import { validateConfig } from '../model/validate';
import type { BindContext, CellIndex, PatchMap } from '../types';
import { settledRefIds, updateSettled } from '../query/panelQueries';
import { useClock } from '../visuals/useSampleStale';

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
  /**
   * The bind result at the current clock: a status after its deadline is stale (spec 3.5). The card, the chart
   * regions, the problem list and the match report read it.
   */
  bound: BindResult;
  /** The patches of `bound`, for the painter and the legend. */
  patches: PatchMap;
  /** The inputs of the cards and the chart regions. */
  cardContext: CardContext;
}

/**
 * The bind pipeline of the panel (spec 3.2): the validation of the config, the bind of the panel data and the
 * stale pass at the clock (`atClock`). A tick of the clock runs the stale pass over the cells, never the bind. The
 * painter, the card, the problem list and the legend read the `status` of the patch at the clock.
 */
export function useBoundDiagram(inputs: BoundDiagramInputs): BoundDiagram {
  const { index, xml, config, data, bindContext, editing = false } = inputs;
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set(settledRefIds(data)));
  const activeSettled = updateSettled(settled, data);
  if (activeSettled !== settled) {
    setSettled(activeSettled);
  }
  const validated = useMemo(() => validateConfig(config), [config]);
  const atBind = useMemo(
    () => bind({ index, xml, validated, data, ctx: bindContext, settled: activeSettled }),
    [index, xml, validated, data, bindContext, activeSettled]
  );
  // the clock reads again after each deadline of the bind; the stale pass keeps each cell, or gives a copy with
  // the stale status. No report entry holds a stale state, so the report is the report of the bind.
  const now = useClock(atBind.deadlines);
  const cells = useMemo(() => atClock(atBind.cells, now), [atBind.cells, now]);
  const bound = useMemo((): BindResult => (cells === atBind.cells ? atBind : { ...atBind, cells }), [atBind, cells]);
  const patches = useMemo(() => patchesOf(bound.cells), [bound.cells]);
  const { theme, replaceVariables, fieldThresholds } = bindContext;
  const cardContext = useMemo(
    (): CardContext => ({ theme, replaceVariables, fieldThresholds, index, xml, editing }),
    [theme, replaceVariables, fieldThresholds, index, xml, editing]
  );
  return { validated, bound, patches, cardContext };
}
