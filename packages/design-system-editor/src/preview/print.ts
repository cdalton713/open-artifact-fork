/** While the page is being printed, everything it draws only on scroll or on request is drawn, and its pictures load. */
import { useId, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { create } from 'zustand';

const PICTURE_BUDGET = 32 * 1024 * 1024;
const UNKNOWN_SIZE = 4 * 1024 * 1024;

interface Picture { source: string; bytes?: number | undefined }
interface Loading { sources: ReadonlySet<string>; bytes: number }
interface Print { active: boolean; loading: Loading }

const none: Loading = { sources: new Set(), bytes: 0 };

/** A picture that would pass the budget is left out; a smaller one after it may still fit. */
export function withPicture(loading: Loading, { source, bytes: size }: Picture): Loading {
  const bytes = size && size > 0 ? size : UNKNOWN_SIZE;
  if (loading.sources.has(source) || loading.bytes + bytes > PICTURE_BUDGET) return loading;
  return { sources: new Set(loading.sources).add(source), bytes: loading.bytes + bytes };
}

export const usePrint = create<Print>()(() => ({ active: false, loading: none }));

export const usePrinting = (): boolean => usePrint((s) => s.active);

/** Pictures on the page that have not loaded yet, in the order they appeared. */
const waiting = new Map<string, Picture>();

function setPrinting(active: boolean): void {
  // The browser copies the page as soon as the event returns.
  flushSync(() => usePrint.setState({ active, loading: active ? [...waiting.values()].reduce(withPicture, none) : none }));
}

/** Follows the browser's print events until the returned function is called. */
export function watchPrinting(page: EventTarget = window): () => void {
  const over = new AbortController();
  let input: AbortController | undefined;
  const end = (): void => {
    input?.abort();
    if (usePrint.getState().active) setPrinting(false);
  };
  page.addEventListener('beforeprint', (event) => {
    setPrinting(true);
    input?.abort();
    if (!event.isTrusted) return;
    // Some browsers never say that printing ended: the next input on the page does.
    input = new AbortController();
    for (const kind of ['pointerdown', 'keydown', 'wheel']) {
      page.addEventListener(kind, end, { capture: true, passive: true, signal: input.signal });
    }
  }, { signal: over.signal });
  page.addEventListener('afterprint', end, { signal: over.signal });
  return () => {
    over.abort();
    end();
  };
}

/** Attributes to spread last on a picture with `loading="lazy"`: printing loads it at once. */
export function usePrintedPicture(source: string | null, bytes?: number) {
  const id = useId();
  const [settled, setSettled] = useState<string | null>(null);
  const pending = source !== null && settled !== source;
  const wanted = usePrint((s) => source !== null && s.loading.sources.has(source));
  const printing = usePrinting();
  useLayoutEffect(() => {
    if (!pending) return;
    const picture = { source, bytes };
    waiting.set(id, picture);
    // Printing draws more of the page, and the pictures in it ask then.
    if (usePrint.getState().active) usePrint.setState((s) => ({ loading: withPicture(s.loading, picture) }));
    return () => { waiting.delete(id); };
  }, [id, pending, source, bytes]);
  const settle = () => setSettled(source);
  return {
    ...(printing && wanted && pending && { loading: 'eager' as const }),
    ...(printing && wanted && pending && { 'aria-busy': true as const }),
    onLoad: settle,
    onError: settle,
  };
}
