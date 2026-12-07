/**
 * The event that the root gets after each write of its view box: a layout pass and each live step of a gesture.
 * The cell places (`useCellPlaces`) map their boxes on it, so they never depend on the order of the effects of a
 * component tree, and they follow a gesture that renders nothing. The card input reads the links again on it, and the
 * chart regions (`ChartLayer`) read their visibility again when the view settles. It does not bubble.
 */
export const LAYOUT_EVENT = 'dmap-layout';

interface LayoutDetail {
  /**
   * A step of a gesture in progress: only the view box moved, and more steps or the layout of the settled view
   * follow.
   */
  live: boolean;
}

/** Tells the listeners of the root that its view box has a new value. `live`: a step of a gesture in progress. */
export function notifyLayout(root: SVGSVGElement, live: boolean): void {
  root.dispatchEvent(new CustomEvent<LayoutDetail>(LAYOUT_EVENT, { detail: { live } }));
}

/** True for the layout event of a step of a gesture in progress. An event with no detail is a settled layout. */
export const isLiveLayout = (event: Event): boolean =>
  (event as CustomEvent<LayoutDetail | null | undefined>).detail?.live === true;
