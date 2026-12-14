import {
  FieldColorModeId,
  FieldConfigProperty,
  PanelPlugin,
  type SelectFieldConfigSettings,
  ThresholdsMode,
} from '@grafana/data';
import { DrawioMapPanel } from './panel/DrawioMapPanel';
import {
  ConfigYamlEditor,
  DiagramEditor,
  HighlightByEditor,
  IconRadioEditor,
  WidthTiersEditor,
} from './options/lazyEditors';
import { autoSpeed } from './binding/linkWidth';
import { drawBeforeData } from './stage/drawBeforeData';
import { DEFAULT_OPTIONS, type HoverKind, migrateOptions, Options } from './types';

export const plugin = new PanelPlugin<Options>(DrawioMapPanel)
  // a panel saved with an earlier Hover focus (a boolean, or the development value `shift`): the radio shows its mode.
  // When the plugin loads for a panel, scenes call the check only when the saved plugin version is the current one;
  // they call the handler when the version differs or the check returns true, but not after a change of the panel
  // type (VizPanel._pluginLoaded). Both callbacks start "Draw before data" for the panel.
  .setMigrationHandler(
    (panel) => {
      drawBeforeData(panel);
      return migrateOptions(panel.options as Options);
    },
    // also at the same plugin version: a boolean or shift focus, or saved summary.maxRows without problems
    (panel) => {
      drawBeforeData(panel);
      const opts = panel.options as Options | undefined;
      const focus = opts?.hover?.focus;
      return (
        typeof focus === 'boolean' ||
        focus === 'shift' ||
        (opts?.summary?.maxRows !== undefined && opts?.problems === undefined)
      );
    }
  )
  .setNoPadding()
  .useFieldConfig({
    standardOptions: {
      [FieldConfigProperty.Unit]: { defaultValue: 'bps' },
      [FieldConfigProperty.Decimals]: {},
      [FieldConfigProperty.Min]: {},
      [FieldConfigProperty.Max]: {},
      [FieldConfigProperty.Mappings]: {},
      [FieldConfigProperty.Links]: {},
      [FieldConfigProperty.Color]: {
        settings: { byValueSupport: true },
        defaultValue: { mode: FieldColorModeId.Thresholds },
      },
      [FieldConfigProperty.Thresholds]: {
        defaultValue: {
          mode: ThresholdsMode.Absolute,
          steps: [
            { value: -Infinity, color: 'green' },
            { value: 60, color: 'yellow' },
            { value: 85, color: 'red' },
          ],
        },
      },
    },
  })
  .setPanelOptions((builder) =>
    builder
      .addCustomEditor({
        id: 'diagram',
        path: 'diagram',
        name: 'Diagram',
        category: ['Diagram'],
        editor: DiagramEditor,
      })
      .addCustomEditor({
        id: 'config',
        path: 'config',
        name: 'Bindings',
        description:
          'The classes and overrides as YAML. The panel stores them as JSON, so YAML comments are not kept. An error in the YAML or in the top level stops the save.',
        category: ['Bindings'],
        editor: ConfigYamlEditor,
      })
      // icons only: four labels do not fit the narrowest options pane
      .addCustomEditor({
        id: 'zoom.mode',
        path: 'zoom.mode',
        name: 'Zoom',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.zoom.mode,
        editor: IconRadioEditor,
        settings: { choices: 'zoom.mode' },
      })
      .addNumberInput({
        path: 'zoom.percent',
        name: 'Zoom %',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.zoom.percent,
        showIf: (o) => o.zoom?.mode === 'custom',
      })
      .addNumberInput({
        path: 'zoom.minScale',
        name: 'Minimum scale',
        description: 'Do not shrink below this scale in Fit modes; the panel scrolls instead. 1 = 100%.',
        category: ['View'],
        defaultValue: 0,
        settings: { min: 0, step: 0.1 },
        showIf: (o) => ['fit', 'fit-width'].includes(o.zoom?.mode ?? 'fit'),
      })
      .addCustomEditor({
        id: 'zoom.align',
        path: 'zoom.align',
        name: 'Align',
        description: 'Where the fitted diagram goes when the panel has a different shape',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.zoom.align,
        editor: IconRadioEditor,
        settings: { choices: 'zoom.align' },
        showIf: (o) => (o.zoom?.mode ?? 'fit') === 'fit',
      })
      .addBooleanSwitch({
        path: 'zoom.wheel',
        name: 'Wheel zoom',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.zoom.wheel,
      })
      .addBooleanSwitch({
        path: 'zoom.pan',
        name: 'Drag pan',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.zoom.pan,
      })
      .addBooleanSwitch({
        path: 'zoom.controls',
        name: 'Zoom buttons',
        description: 'Show Zoom in and Zoom out buttons in the top-left corner of the panel.',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.zoom.controls,
      })
      .addRadio({
        path: 'linkWidth.mode',
        name: 'Link width',
        description: 'What the width of a link shows. The colour shows the load in both modes.',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.linkWidth.mode,
        settings: {
          options: [
            { value: 'load', label: 'Load', description: 'From Link width min to max with the load in percent' },
            {
              value: 'capacity',
              label: 'Link speed',
              description: 'From the capacity of the link (log scale, or speed tiers)',
            },
          ],
        },
      })
      .addNumberInput({
        path: 'linkWidth.min',
        name: 'Link width min',
        description:
          'The thinnest link. In Link speed mode: the slowest link of the panel, and a link with no capacity.',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.linkWidth.min,
      })
      .addNumberInput({
        path: 'linkWidth.max',
        name: 'Link width max',
        category: ['View'],
        description: 'The thickest link. In Link speed mode with no tiers: the width of the fastest link of the panel.',
        defaultValue: DEFAULT_OPTIONS.linkWidth.max,
        showIf: (o) => o.linkWidth?.mode !== 'capacity' || autoSpeed(o.linkWidth),
      })
      .addCustomEditor({
        id: 'linkWidth.tiers',
        path: 'linkWidth.tiers',
        name: 'Speed tiers',
        description:
          'Empty: automatic, a log scale of the link speeds on the panel from Link width min to max. Or speed: width pairs, lowest speed first: a link takes the width of the highest tier at or below its capacity. Speeds in bit/s with k, M, G or T.',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.linkWidth.tiers,
        editor: WidthTiersEditor,
        showIf: (o) => o.linkWidth?.mode === 'capacity',
      })
      .addRadio({
        path: 'hover.focus',
        name: 'Hover focus',
        description:
          'The rest of the diagram dims around the link or the node under the pointer: the link with its two ends, or the node with its links and their other ends, stay bright. On: Shift over a hover card hides the card; Shift with no hover card turns the dim off for the whole map. Off: the dim shows only while Shift is held.',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.hover.focus,
        settings: {
          options: [
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ],
        },
      })
      .addMultiSelect<HoverKind, SelectFieldConfigSettings<HoverKind>>({
        path: 'hover.kinds',
        name: 'Hover kinds',
        description:
          'The cells that open a hover or pinned card. A cell opens a card only when the card has rows or links.',
        category: ['View'],
        // the builder types defaultValue as one option value; a multi-select stores an array
        defaultValue: DEFAULT_OPTIONS.hover.kinds as unknown as HoverKind,
        settings: {
          options: [
            { value: 'node', label: 'Node' },
            { value: 'link', label: 'Link' },
            { value: 'port', label: 'Port' },
            { value: 'link-label', label: 'Link label' },
            { value: 'group', label: 'Group' },
            { value: 'canvas', label: 'Canvas' },
            { value: 'legend', label: 'Legend' },
            { value: 'other', label: 'Other' },
          ],
        },
      })
      .addCustomEditor({
        id: 'highlightBy',
        path: 'highlightBy',
        name: 'Highlight by',
        description:
          'Cell attributes for the Highlight by control in the panel: an attribute name (role) or a path (site/room/rack) that tells repeated values apart by their parent attributes. Empty: no control.',
        category: ['View'],
        defaultValue: [],
        editor: HighlightByEditor,
      })
      .addBooleanSwitch({
        path: 'problems.show',
        name: 'Show problems',
        description:
          'Show data problems in the problem icon in the top-left corner. Panel edit still shows setup problems when off.',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.problems.show,
      })
      .addColorPicker({
        path: 'stale.color',
        name: 'Stale colour',
        description:
          'The colour of a cell or a link whose last sample is older than its freshness. The problem icon and the legend use it too.',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.stale.color,
      })
      .addBooleanSwitch({
        path: 'drawBeforeData',
        name: 'Draw before data',
        description: 'Draw the diagram with grey cells before the first query result (best-effort).',
        category: ['View'],
        defaultValue: DEFAULT_OPTIONS.drawBeforeData,
      })
      .addBooleanSwitch({
        path: 'legend.show',
        name: 'Show legend',
        description: 'The colours of the bound cells and their thresholds, from the field config and the status rules.',
        category: ['Legend'],
        defaultValue: DEFAULT_OPTIONS.legend.show,
      })
      .addCustomEditor({
        id: 'legend.corner',
        path: 'legend.corner',
        name: 'Corner',
        category: ['Legend'],
        defaultValue: DEFAULT_OPTIONS.legend.corner,
        editor: IconRadioEditor,
        settings: { choices: 'legend.corner' },
        showIf: (o) => o.legend?.show !== false,
      })
      .addBooleanSwitch({
        path: 'legend.collapsed',
        name: 'Start collapsed',
        description: 'The legend starts as a small chip. Click the chip to open it. Drag it to move it.',
        category: ['Legend'],
        defaultValue: DEFAULT_OPTIONS.legend.collapsed,
        showIf: (o) => o.legend?.show !== false,
      })
      .addBooleanSwitch({
        path: 'legend.timestamp',
        name: 'Show last data timestamp',
        description:
          'The time of the newest sample of the panel data, in the dashboard time zone. It shows at the bottom, beside the legend.',
        category: ['Legend'],
        defaultValue: DEFAULT_OPTIONS.legend.timestamp,
      })
  );
