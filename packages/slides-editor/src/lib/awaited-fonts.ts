/** Fonts a layout cannot be measured without: the text of a slide would be set in something else than it will be shown in. */

import { familyList, isOfficeFont } from '@openartifactsai/slides-core';

const GENERIC = /^(?:serif|sans-serif|monospace|cursive|system-ui|ui-[a-z-]+|-apple-system)$/i;

/**
 * The font a stack has to wait for, if any: its first one while that is not here (`draws`). An Office font is not
 * waited for when the font named after it is here, which is what the text is shown in without Office.
 */
export function awaitedFont(stack: string, draws: (family: string) => boolean): string | null {
  const [first, second] = familyList(stack);
  if (!first || GENERIC.test(first) || draws(first)) return null;
  const standIn = second !== undefined && !GENERIC.test(second) && draws(second);
  return standIn && isOfficeFont(first) ? null : first;
}
