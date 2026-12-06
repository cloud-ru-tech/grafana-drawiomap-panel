import { useMemo, useState } from 'react';
import type { GrafanaTheme2, PanelData, ScopedVars, ThresholdsConfig } from '@grafana/data';
import { bind, patchesOf, type BindResult } from '../binding/bind';
import { chartUses, type ChartUse } from '../binding/chartUses';
import { bindContextFor, type CardContext } from '../binding/context';
import { atClock } from '../binding/freshness';
import { validateConfig } from '../model/validate';
import type { CellIndex, LinkWidthOptions, PatchMap } from '../types';
import { settledRefIds, updateSettled } from '../query/panelQueries';
import { useClock } from '../visuals/useSampleStale';

/** The inputs of the panel and of the bindings editor: the diagram, the config, the data and the display options. */
export interface BoundDiagramInputs {
  index: CellIndex;
  /** The diagram XML: its drawn ends take precedence over the export-time portograph ends. */
  xml: string | undefined;
  /** `Options.config`, as saved, or the draft of the bindings editor */
  config: unknown;
  data: PanelData;
  /** The Link width option. The hook reads it by value: a new object with the same widths binds nothing again. */
  linkWidth: LinkWidthOptions;
  theme: GrafanaTheme2;
  /** The panel default thresholds. They apply when a field has none. */
  fieldThresholds?: ThresholdsConfig;
  replaceVariables: (text: string, scopedVars?: ScopedVars) => string;
  timeZone: string;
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
  /** The chart regions of the bind (spec 3.9). The clock does not change them. */
  charts: ChartUse[];
  /** The inputs of the cards and the chart regions. */
  cardContext: CardContext;
  /** The Link width option by value: the same object until a width changes. The legend reads it. */
  linkWidth: LinkWidthOptions;
}

/**
 * The bind pipeline of the panel (spec 3.2): the validation of the config, the bind of the panel data and the
 * stale pass at the clock (`atClock`). The hook owns the setup of the bind: the width options by value, the bind
 * context and the settled refIds. A tick of the clock runs the stale pass over the cells, never the bind. The
 * painter, the card, the problem list and the legend read the `status` of the patch at the clock.
 */
export function useBoundDiagram(inputs: BoundDiagramInputs): BoundDiagram {
  const { index, xml, config, data, theme, fieldThresholds, replaceVariables, timeZone, editing = false } = inputs;
  const { min, max, mode, tiers } = inputs.linkWidth;
  // the width options by value: a new options object with the same widths binds nothing again (the tiers array
  // keeps its identity until the option changes)
  const linkWidth = useMemo<LinkWidthOptions>(() => ({ min, max, mode, tiers }), [min, max, mode, tiers]);
  const bindContext = useMemo(
    () => bindContextFor({ theme, fieldThresholds, replaceVariables, timeZone, linkWidth }),
    [theme, fieldThresholds, replaceVariables, timeZone, linkWidth]
  );
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set(settledRefIds(data)));
  const activeSettled = updateSettled(settled, data);
  if (activeSettled !== settled) {
    setSettled(activeSettled);
  }
  const validated = useMemo(() => validateConfig(config), [config]);
  // The bind runs on new data, a new diagram, a new config or a new display option: the first memo level.
  const atBind = useMemo(
    () => bind({ index, xml, validated, data, ctx: bindContext, settled: activeSettled }),
    [index, xml, validated, data, bindContext, activeSettled]
  );
  const charts = useMemo(() => chartUses(atBind), [atBind]);
  // The second memo level: the clock reads again after each deadline of the bind, and the stale pass keeps each
  // cell, or gives a copy with the stale status. No report entry holds a stale state, so the report is the report
  // of the bind.
  const now = useClock(atBind.deadlines);
  const cells = useMemo(() => atClock(atBind.cells, now), [atBind.cells, now]);
  const bound = useMemo((): BindResult => (cells === atBind.cells ? atBind : { ...atBind, cells }), [atBind, cells]);
  const patches = useMemo(() => patchesOf(bound.cells), [bound.cells]);
  const cardContext = useMemo(
    (): CardContext => ({ theme, replaceVariables, fieldThresholds, index, xml, editing }),
    [theme, replaceVariables, fieldThresholds, index, xml, editing]
  );
  return { validated, bound, patches, charts, cardContext, linkWidth };
}
