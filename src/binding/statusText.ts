import type { StatusV4Fields } from '../types';

export const NO_DATA_LABEL = 'No data';

/**
 * Short text for a cell status (used on hover cards, cell `aria-label`, and `data-dmap-reason`).
 * Setup-blocked causes hide their internal details in view mode (`editing = false`) and show "No data" instead.
 */
export function statusShortText(
  status: Pick<StatusV4Fields, 'statusKind' | 'partial' | 'missingAttr'> & { reason?: string },
  editing = false,
  fallbackText = ''
): string {
  switch (status.statusKind) {
    case 'stale':
      return 'Old data';
    case 'query-failed':
    case 'unsupported-data':
      return 'Query failed';
    case 'loading':
      return 'Loading data';
    case 'no-data-down':
    case 'no-data-nodata':
      return NO_DATA_LABEL;
    case 'no-value':
      return 'No value';
    case 'partial-no-value':
      return editing && status.partial
        ? `Incomplete data (${status.partial.empty} of ${status.partial.total} empty)`
        : 'Incomplete data';
    case 'missing-timestamp':
      return editing ? 'Data has no time' : NO_DATA_LABEL;
    case 'invalid-binding':
      return editing ? 'Binding is not valid' : NO_DATA_LABEL;
    case 'unknown-class':
      return editing ? 'Unknown class' : NO_DATA_LABEL;
    case 'class-no-match':
      return editing ? 'Class has no match' : NO_DATA_LABEL;
    case 'unknown-query':
      return editing ? 'Unknown query' : NO_DATA_LABEL;
    case 'missing-attr':
      return editing
        ? status.missingAttr
          ? `No attribute "${status.missingAttr}"`
          : (status.reason ?? NO_DATA_LABEL)
        : NO_DATA_LABEL;
    case 'matcher-error':
      return editing ? 'Regex is not valid' : NO_DATA_LABEL;
    default:
      return status.reason || fallbackText;
  }
}
