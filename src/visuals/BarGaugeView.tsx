import React from 'react';
import { formattedValueToString, VizOrientation, type DisplayValue, type FieldConfig } from '@grafana/data';
import type { BarGaugeDisplayMode } from '@grafana/schema';
import { BarGauge, useTheme2 } from '@grafana/ui';
import { plotHeightOf, StaleHint, TextLine } from './StaleHint';

const NO_BOUNDS_HINT = 'Set a meaningful minimum and maximum to show a bar.';

export function BarGaugeView({
  value,
  field,
  width,
  height,
  stale,
}: {
  value: DisplayValue;
  field: FieldConfig;
  width: number;
  height: number;
  /** the stale state of the chart (spec 3.5 step 6) */
  stale?: boolean;
}) {
  const theme = useTheme2();
  const hint = stale ? <StaleHint /> : null;
  const barHeight = plotHeightOf(height, stale ? 1 : 0);
  const bounded = Number.isFinite(field.min) && Number.isFinite(field.max) && field.max! > field.min!;
  if (!bounded || barHeight === null) {
    return (
      <div>
        {hint}
        <TextLine title={formattedValueToString(value)}>{formattedValueToString(value)}</TextLine>
        {bounded ? null : (
          <TextLine role="status" title={NO_BOUNDS_HINT} color={theme.colors.text.secondary}>
            {NO_BOUNDS_HINT}
          </TextLine>
        )}
      </div>
    );
  }
  return (
    <div>
      {hint}
      <BarGauge
        value={value}
        field={field}
        width={width}
        height={barHeight}
        theme={theme}
        orientation={VizOrientation.Horizontal}
        // String literal avoids a runtime @grafana/schema import (not a Grafana external) in dist/module.js.
        displayMode={'basic' as BarGaugeDisplayMode.Basic}
        isOverflow={false}
      />
    </div>
  );
}
