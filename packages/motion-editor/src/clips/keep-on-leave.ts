import { useEffect, useLayoutEffect, useRef } from 'react';
import { registerFieldEdit } from '../engine/field-edits.ts';

/** Save the final draft before the next panel measures itself. A disabled field waits for passive cleanup. */
export function useKeepOnLeave(keep: () => void, deferred: boolean, changed: boolean) {
  const latest = useRef({ keep, deferred, changed, handled: false });
  useLayoutEffect(() => {
    latest.current = { keep, deferred, changed, handled: false };
  });
  const blur = (): void => {
    if (!latest.current.handled) latest.current.keep();
  };
  const consume = (): void => {
    if (latest.current.changed) blur();
  };
  useLayoutEffect(() => {
    if (changed) return registerFieldEdit(consume);
  }, [changed]);
  useLayoutEffect(() => () => {
    if (!latest.current.deferred) consume();
  }, []);
  useEffect(() => () => {
    if (latest.current.deferred) consume();
  }, []);
  // Escape can move focus before React has rendered the discarded draft.
  const handled = (): void => { latest.current.handled = true; };
  return { handled, blur };
}
