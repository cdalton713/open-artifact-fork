/** The quiet line under a text color: how well it reads on what is behind it. */

import { useEffect, useRef, type ReactElement } from 'react';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { colorCode, colorName } from '../lib/color-names.ts';
import { ratioFigure, type ContrastVerdict } from '../lib/contrast.ts';
import { announce } from '../services/announce.ts';
import { textContrast, type TextTargets } from '../services/card-text.ts';

export function contrastSentence({ passes, ratio, min, ground }: ContrastVerdict): string {
  const figure = uiFormat`${ratioFigure(ratio)} to 1`;
  const on = colorName(ground) ?? colorCode(ground);
  if (!on) return passes ? uiText('Good contrast') : uiText('Poor contrast');
  return passes ? uiFormat`Good contrast, ${figure} on ${on}` : uiFormat`Poor contrast, ${figure} on ${on}, below ${uiFormat`${ratioFigure(min)} to 1`}`;
}

/**
 * The verdict as text. A change that leaves the text hard to read is also
 * announced, once the new colors have been read; `subject` names what is
 * selected, so picking something else says nothing.
 */
export function ContrastNote({ targets, subject, className }: { targets: TextTargets | null; subject: string; className?: string }): ReactElement | null {
  const verdict = targets ? textContrast(targets) : null;
  const sentence = verdict ? contrastSentence(verdict) : '';
  const said = useRef({ subject, sentence });
  useEffect(() => {
    const before = said.current;
    said.current = { subject, sentence };
    if (before.subject === subject && before.sentence !== sentence && verdict && !verdict.passes) announce(sentence);
  }, [subject, sentence]); // eslint-disable-line react-hooks/exhaustive-deps
  return verdict ? (
    <p data-contrast={verdict.passes ? 'good' : 'poor'} className={`text-[11px] leading-[15px] text-chrome-muted ${className ?? ''}`}>
      {sentence}
    </p>
  ) : null;
}
