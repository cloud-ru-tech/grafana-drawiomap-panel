import { type GrafanaTheme2, type ScopedVars, type ThresholdsConfig } from '@grafana/data';
import { fieldDisplay } from '../query/frames';
import type { BindContext, LinkWidthOptions } from '../types';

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
