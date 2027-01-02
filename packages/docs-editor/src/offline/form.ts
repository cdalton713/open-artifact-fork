/** How much of a pill's words fit where it stands. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PillForm } from './words.ts';

/** The longest form of the words that fits where the pill stands; longer ones are tried again when the window's width changes. */
export function useForm(words: string, least: PillForm) {
  const box = useRef<HTMLSpanElement>(null);
  const [form, setForm] = useState<PillForm>(least);
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const resized = () => setWidth(window.innerWidth);
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, []);
  useLayoutEffect(() => setForm(least), [words, least, width]);
  useLayoutEffect(() => {
    const span = box.current;
    if (span && span.scrollWidth > span.clientWidth + 1) setForm(form => Math.min(form + 1, 3) as PillForm);
  });
  return { form, words: box };
}
