import type { ScopedVars } from '@grafana/data';
import { resolveLink, type TemplateScope } from '../binding/template';

/** The path of a Grafana dashboard: /d/<uid>, also below a sub path and on another host. */
const DASHBOARD_PATH = /(?:^|\/)d\/[^/]+/;

/** The footer title of a rule url without urlTitle: "Open dashboard" for a dashboard url, else "Open <card title>". */
export function defaultUrlTitle(href: string, cardTitle: string): string {
  // remove the scheme and host, then the query and the fragment
  const path = href.replace(/^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]*/i, '').replace(/[?#].*$/, '');
  return DASHBOARD_PATH.test(path) ? 'Open dashboard' : `Open ${cardTitle}`;
}

/**
 * The URL of a cell (spec 3.3, A17), as `resolveLink` gives it. Null when the panel does not show the URL: a schema
 * error, a placeholder that the cell cannot fill, or a final text that `isAllowedUrl` refuses.
 */
export function resolveUrl(
  url: string,
  scope: TemplateScope,
  replaceVariables: (s: string, v?: ScopedVars) => string
): string | null {
  return resolveLink(url, 'url', scope, replaceVariables).text;
}

/**
 * A title (urlTitle, a drilldown label), as `resolveLink` gives it. Null when the panel does not show the title.
 */
export function resolveTitle(
  title: string,
  scope: TemplateScope,
  replaceVariables: (s: string, v?: ScopedVars) => string
): string | null {
  return resolveLink(title, 'title', scope, replaceVariables).text;
}
