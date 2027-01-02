import { useCallback, useLayoutEffect, useState, type Ref, type RefCallback } from 'react';

/** What {@link createFocusKeeper} reads of a button. */
export interface KeptControl extends EventTarget {
  readonly disabled: boolean;
  readonly ownerDocument: EventTarget & { readonly activeElement: object | null; readonly body: object | null };
  focus(options?: FocusOptions): void;
}

/** Gives a control its focus back once it can take it again. */
export function createFocusKeeper<T extends KeptControl = KeptControl>() {
  let node: T | null = null;
  let held = false;
  return {
    /** Watches the control; the returned function stops watching. */
    attach(next: T): () => void {
      node = next;
      const doc = next.ownerDocument;
      // The page is watched only while the button's focus is remembered: most buttons never have it.
      const forget = (): void => {
        held = false;
        unwatch();
      };
      const elsewhere = (event: Event): void => {
        if (event.target !== next) forget();
      };
      const watch = (): void => {
        doc.addEventListener('focusin', elsewhere, true);
        doc.addEventListener('pointerdown', elsewhere, true);
      };
      const unwatch = (): void => {
        doc.removeEventListener('focusin', elsewhere, true);
        doc.removeEventListener('pointerdown', elsewhere, true);
      };
      const took = (): void => {
        held = true;
        watch();
      };
      // A control that loses focus by being disabled names no other element and is disabled by then.
      const left = (event: Event): void => {
        if ((event as FocusEvent).relatedTarget !== null || !next.disabled) forget();
      };
      if (held) watch();
      next.addEventListener('focus', took);
      next.addEventListener('blur', left);
      return () => {
        next.removeEventListener('focus', took);
        next.removeEventListener('blur', left);
        unwatch();
      };
    },
    restore(): void {
      if (!held || node === null) return;
      const active = node.ownerDocument.activeElement;
      if (active === null || active === node.ownerDocument.body) node.focus({ preventScroll: true });
    },
  };
}

/** A ref for a button that returns its focus after being disabled, when nothing else took it meanwhile. */
export function useFocusReturn<T extends HTMLButtonElement>(disabled: boolean, ref?: Ref<T>): RefCallback<T> {
  const [keeper] = useState(() => createFocusKeeper<T>());
  useLayoutEffect(() => {
    if (!disabled) keeper.restore();
  }, [disabled, keeper]);
  return useCallback(
    (node: T | null) => {
      if (node === null) return;
      const stop = keeper.attach(node);
      const given = typeof ref === 'function' ? ref(node) : undefined;
      if (typeof ref === 'object' && ref !== null) ref.current = node;
      return () => {
        stop();
        if (typeof given === 'function') given();
        else if (typeof ref === 'function') ref(null);
        else if (ref) ref.current = null;
      };
    },
    [keeper, ref],
  );
}
