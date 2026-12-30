import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { withEditOrigin } from '../engine/edit-origin.ts';
import { registerFieldEdit } from '../engine/field-edits.ts';
import { historyKey } from './position.ts';

/** Accumulate arrow steps, but expose their final value to history, navigation and save immediately. */
export function useDelayedCaption<T>(commit: (value: T) => void, deferred = false) {
  const latest = useRef({ commit, deferred });
  useLayoutEffect(() => { latest.current = { commit, deferred }; });
  const [edit] = useState(() => {
    type ArrowEdit = {
      value: T;
      finish: () => void;
      unsubscribe: () => void;
      timeout: ReturnType<typeof setTimeout>;
    };
    let pending: ArrowEdit | undefined;
    function flush(): void {
      const step = pending;
      if (step === undefined) return;
      pending = undefined;
      clearTimeout(step.timeout);
      step.unsubscribe();
      step.finish();
    }
    function put(value: T): void {
      if (pending) clearTimeout(pending.timeout);
      pending = {
        value,
        finish: withEditOrigin(() => latest.current.commit(value)),
        unsubscribe: pending?.unsubscribe ?? registerFieldEdit(flush),
        timeout: setTimeout(flush, 600),
      };
    }
    return { flush, put, current: () => pending?.value };
  });
  useLayoutEffect(() => {
    const history = (event: KeyboardEvent): void => {
      if (historyKey(event)) edit.flush();
    };
    window.addEventListener('keydown', history, true);
    return () => {
      window.removeEventListener('keydown', history, true);
      if (!latest.current.deferred) edit.flush();
    };
  }, [edit]);
  useEffect(() => () => {
    if (latest.current.deferred) edit.flush();
  }, [edit]);
  return edit;
}
