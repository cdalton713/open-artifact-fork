/** The motion rules of the open deck's style sheets (services/motion.ts), read once per sheet. */

import { currentSourceDeck } from '../state/deck.ts';
import { readMotionRules } from './motion.ts';

let last: { css: readonly string[]; rules: ReturnType<typeof readMotionRules> } | undefined;

export function deckMotionCss(): readonly string[] {
  return currentSourceDeck()?.sheet.motion ?? NO_CSS;
}

const NO_CSS: readonly string[] = [];

export function deckMotionRules(): ReturnType<typeof readMotionRules> {
  const css = deckMotionCss();
  if (last?.css !== css) last = { css, rules: readMotionRules(css) };
  return last.rules;
}
