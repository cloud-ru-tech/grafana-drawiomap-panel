/*
 * The value labels of the link halves: the only module that touches the DOM for them. One layer, the last child of
 * the root svg; one <text> per labelled half; the placement runs once per stage (docs/superpowers/specs/
 * 2026-10-25-link-value-labels-design.md, sections 6 and 7) and a data refresh changes the texts.
 *
 * The modules of the folder, from the bottom up: `legs` (the root polylines of a link), `obstacles` (what a label
 * must not cover), `types` (the state of a layer), `text` (the texts, the slots and the <text> elements), `cuts` (the
 * gaps in the strokes under the texts) and `layout` (the placement, the refresh, the scale and the fonts).
 */

export { cutPattern } from './cuts';
export { renderLinkLabels, setLinkLabelScale, watchLinkLabelFonts } from './layout';
export { stageObstacles } from './obstacles';
export { haloColour, LINK_LABEL_CLASS, LINK_LABEL_LAYER_CLASS, linkLabelText } from './text';
export type { LinkLabelCounts, LinkLabelOptions, StageRect } from './types';
