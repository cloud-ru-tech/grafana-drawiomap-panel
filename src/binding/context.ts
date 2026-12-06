import { type GrafanaTheme2, type ScopedVars, type ThresholdsConfig } from '@grafana/data';
import { fieldDisplay } from '../query/frames';
import type { BindContext, CardDisplayContext, CellIndex, LinkWidthOptions } from '../types';

export interface ContextInputs {
  theme: GrafanaTheme2;
  /** The panel default thresholds. They apply when a field has none. */
  fieldThresholds?: ThresholdsConfig;
  replaceVariables: (text: string, scopedVars?: ScopedVars) => string;
  timeZone: string;
  linkWidth: LinkWidthOptions;
}

/** The inputs of `bindPlan` for the panel and for the bindings popup. */
export function bindContextFor(inputs: ContextInputs): BindContext {
  return {
    theme: inputs.theme,
    fieldThresholds: inputs.fieldThresholds,
    replaceVariables: inputs.replaceVariables,
    display: (series, value) => fieldDisplay(series.field, inputs.theme, inputs.timeZone)(value),
    linkWidth: { ...inputs.linkWidth },
  };
}

/**
 * The inputs of a card and of a chart region, next to the bound cells: the display context, and the diagram for the
 * title of the card (the XML gives the drawn ends of a link).
 */
export interface CardContext extends CardDisplayContext {
  index: CellIndex;
  /** The diagram XML: its drawn ends take precedence over the export-time portograph ends. */
  xml?: string;
  /** Panel edit shows setup details in card rows; view mode hides setup internals. */
  editing?: boolean;
}
