import type { ChartConfig } from '../config/v4';
import type { BindResult } from './bind';
import type { UsePath } from '../config/report';

/** One chart region of a cell (spec 3.9): the `chart` of its effective class and the YAML path of the chart. */
export interface ChartUse {
  cellId: string;
  chart: ChartConfig;
  /** `classes.<class>.chart` or `overrides.<id>.chart`; an `updown` chart reads the uses `<path>.a2b` and `.b2a` */
  path: UsePath;
}

/** The chart regions of the bind: one for each cell whose effective class has a `chart` (spec 3.9). */
export function chartUses(bound: Pick<BindResult, 'cells'>): ChartUse[] {
  const charts: ChartUse[] = [];
  for (const [cellId, cell] of bound.cells) {
    // an `updown` chart has two uses, `<path>.a2b` and `<path>.b2a`: the first gives the chart
    const use = cell.uses.find((u) => u.use.kind === 'chart')?.use;
    if (!use?.row || use.row.kind === 'metadata' || use.row.kind === 'drilldown') {
      continue;
    }
    const chart = use.row;
    const path = chart.kind === 'updown' ? use.path.replace(/\.a2b$/, '') : use.path;
    charts.push({ cellId, chart, path });
  }
  return charts;
}
