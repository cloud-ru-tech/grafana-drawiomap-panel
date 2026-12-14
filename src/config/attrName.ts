/**
 * The rules of a cell attribute name that view mode needs. The texts that explain a bad name are in
 * `cellAttrNames.ts`, for the editors only: they do not go to every viewer.
 */
export const META_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;
export const RESERVED_META = /^(?:pg-.*|id|label|placeholders|xml.*)$/i;

/** Fold ASCII letters only, so a non-ASCII name cannot become a valid ASCII name. */
export function canonicalAttrName(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));
}

/** The attributes that the panel or draw.io own: the inspector shows them and never writes them. */
export const isReservedAttr = (name: string) => RESERVED_META.test(name);
