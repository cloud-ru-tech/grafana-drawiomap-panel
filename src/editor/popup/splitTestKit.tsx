import { CoreApp, dateTime, FieldType, LoadingState, ThresholdsMode, toDataFrame, type PanelData } from '@grafana/data';
import type { Options } from '../../types';
import type { SplitEditorProps } from './SplitEditor';

/** Three cells: `a` and `b` bind the class `dev`, `c` binds `sw`. */
export const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100">' +
  '<g data-cell-id="a" data-meta-bind="dev" data-meta-key="a"><rect width="40" height="30"/><text>A</text></g>' +
  '<g data-cell-id="b" data-meta-bind="dev" data-meta-key="b"><rect x="50" width="40" height="30"/><text>B</text></g>' +
  '<g data-cell-id="c" data-meta-bind="sw" data-meta-key="c"><rect x="100" width="40" height="30"/><text>C</text></g>' +
  '</svg>';

export const CONFIG = {
  version: 4,
  classes: {
    dev: { match: { key: 'job' }, status: 'up' },
    sw: { match: { key: 'job' }, status: 'up' },
  },
  overrides: {},
};

/** One sample now: the series of `a` and of `c`. `b` has no series. */
export function demoData(): PanelData {
  const now = Date.now();
  const range = { from: dateTime(now - 300_000), to: dateTime(now), raw: { from: 'now-5m', to: 'now' } };
  const frame = (job: string) =>
    toDataFrame({
      refId: 'up',
      fields: [
        { name: 'Time', type: FieldType.time, values: [now] },
        { name: 'Value', type: FieldType.number, values: [1], labels: { job } },
      ],
    });
  return {
    state: LoadingState.Done,
    series: [frame('a'), frame('c')],
    timeRange: range,
    request: {
      requestId: 'split',
      app: CoreApp.PanelEditor,
      startTime: now,
      range,
      timezone: 'utc',
      scopedVars: {},
      interval: '1m',
      intervalMs: 60_000,
      targets: [{ refId: 'up' }],
    },
  };
}

export function editorProps(over: Partial<SplitEditorProps> = {}): SplitEditorProps {
  const options = {
    config: CONFIG,
    diagram: { xml: '<mxfile/>', svg: SVG, hash: 'split-1', updatedAt: '' },
  } as unknown as Options;
  return {
    options,
    data: demoData(),
    timeZone: 'utc',
    fieldConfig: {
      defaults: {
        thresholds: { mode: ThresholdsMode.Absolute, steps: [{ value: -Infinity, color: 'green' }] },
      },
      overrides: [],
    },
    replaceVariables: (s: string) => s,
    ...over,
  };
}

// The split suites take the fake Monaco from here, with the props and the data of the popup.
export { createFakeMonaco, type Position } from '../fakeMonaco.testKit';
