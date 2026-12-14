import { canonicalAttrName, isReservedAttr, META_KEY } from './attrName';

export { canonicalAttrName, isReservedAttr, META_KEY, RESERVED_META } from './attrName';

/** Explain an invalid cell attribute name, or return undefined. Give the name in lowercase. */
export function attrNameProblem(name: string): string | undefined {
  if (!name) {
    return 'Enter a name.';
  }
  if (name === '__proto__') {
    return 'The name __proto__ is not allowed.';
  }
  if (!META_KEY.test(name)) {
    return 'Use a letter or _ first, then letters, digits, _ or -.';
  }
  if (isReservedAttr(name)) {
    return `The name ${name} is reserved. The panel or draw.io owns it.`;
  }
  return undefined;
}

/** True when the editor can write this cell attribute name. */
export function isWritableCellAttr(name: string): boolean {
  return META_KEY.test(name) && attrNameProblem(canonicalAttrName(name)) === undefined;
}
