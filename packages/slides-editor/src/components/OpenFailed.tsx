/** The deck could not be opened: why, and Try again. It stays up while another attempt runs. */

import { uiText } from '../i18n/locale.ts';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Loader2, TriangleAlert } from 'lucide-react';
import { announce } from '@openartifactsai/editor-kit';
import { Button, EmptyState } from '@openartifactsai/ui';
import { useDeck } from '../state/deck.ts';
import { useReopening } from '../services/open-retry.ts';

/** `land` puts the focus into the deck, for a person whose focus was on the button when it opened. */
export function OpenFailed({ retry, land }: { retry: () => void; land: () => void }): ReactNode {
  const error = useDeck((s) => s.error);
  const trying = useReopening((s) => s.trying);
  const button = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  const focused = useRef(false);
  const latest = useRef(land);
  const [answers, setAnswers] = useState(0);

  useLayoutEffect(() => {
    latest.current = land;
  });
  // Read before the button leaves the page, which drops its focus.
  useLayoutEffect(() => {
    const node = button.current;
    return () => { focused.current = node !== null && document.activeElement === node; };
  }, []);
  useEffect(() => () => {
    if (useDeck.getState().status !== 'ready') return;
    if (focused.current) latest.current();
    if (asked.current || focused.current) announce(uiText('The latest content loaded'));
  }, []);
  useEffect(() => {
    if (trying || !asked.current) return;
    asked.current = false;
    setAnswers((n) => n + 1);
  }, [trying]);

  return (
    <div className="h-full bg-canvas">
      <EmptyState icon={<TriangleAlert className="size-6" />} title={uiText('This presentation could not be opened')}>
        {/* A key per answer: the same reason is read out again after another press. */}
        <p key={answers} role="alert">{error}</p>
        <Button
          ref={button}
          className="mt-3"
          aria-disabled={trying || undefined}
          icon={trying ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : undefined}
          onClick={() => {
            asked.current = true;
            retry();
          }}
        >
          {uiText('Try again')}
        </Button>
      </EmptyState>
    </div>
  );
}
