/** What a screen reader hears during a show: the slide and what each step brings in on the stage, the slide alone in the speaker views. */

import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Slide } from '@openartifactsai/slides-core';
import { useAnnouncer } from '@openartifactsai/editor-kit';
import { blankScreenWords, type BlankScreen } from '../../lib/show-keys.ts';
import type { BuildStep } from '../../services/present.ts';
import { stepWords, type Spoken } from '../../services/words-brought-in.ts';

/** A step rests this long before it is said, ms; longer when the next one comes by itself. */
const REST_MS = 500;
const REST_BEFORE_AUTO_MS = 700;

function Region({ children }: { children: ReactNode }): ReactNode {
  return (
    <span role="status" aria-atomic="true" className="sr-only">
      {children}
    </span>
  );
}

/** Props of {@link ShowAnnouncer}. */
export interface ShowAnnouncerProps {
  slide: Slide;
  steps: readonly BuildStep[];
  done: number;
  /** The slide's place in the show, 0-based. */
  index: number;
  count: number;
  blank: BlankScreen | null;
  /** The grid is open: its tiles name themselves. */
  quiet: boolean;
  /** Say nothing while the page is not the one with focus (a slide on its own, shown beside others). */
  onlyFocused: boolean;
}

/** Says where the show is once it rests there. */
export function ShowAnnouncer({ slide, steps, done, index, count, blank, quiet, onlyFocused }: ShowAnnouncerProps): ReactNode {
  const [words, setWords] = useState('');
  const last = useRef<Spoken | null>(null);
  const say = useEffectEvent(() => {
    if (onlyFocused && !document.hasFocus()) return;
    setWords(blank ? blankScreenWords(blank) : stepWords(slide, steps, done, { index, count }, last.current));
    last.current = { id: slide.id, done, blank: blank !== null };
  });
  const rest = !blank && steps[done]?.auto ? REST_BEFORE_AUTO_MS : REST_MS;
  useEffect(() => {
    setWords('');
    if (quiet) return;
    const timer = setTimeout(() => say(), rest);
    return () => clearTimeout(timer);
  }, [slide.id, done, blank, quiet, rest]);
  return (
    <Region>
      <span role="paragraph">{words}</span>
    </Region>
  );
}

/**
 * The live region of a speaker view: `words` each time they change (unless
 * the element just focused is `named` so), and what the editor announces
 * while this window has the focus.
 */
export function SpeakerAnnouncer({ words, named, view }: { words: string; named: RefObject<string | null>; view: Window }): ReactNode {
  const [said, setSaid] = useState({ text: '', serial: 0 });
  const seen = useRef(words);
  useEffect(() => {
    if (words === seen.current) return;
    seen.current = words;
    const heard = named.current === words;
    named.current = null;
    if (!heard) setSaid(({ serial }) => ({ text: words, serial: serial + 1 }));
  }, [words, named]);
  useEffect(
    () =>
      useAnnouncer.subscribe(({ message }) => {
        if (view.document.hasFocus()) setSaid(({ serial }) => ({ text: message, serial: serial + 1 }));
      }),
    [view],
  );
  return (
    <Region>
      <span key={said.serial}>{said.text}</span>
    </Region>
  );
}
