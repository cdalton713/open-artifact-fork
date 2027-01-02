import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { LoaderCircle, X } from 'lucide-react';
import { Card } from '@openartifactsai/editor-kit/react';
import { Button, IconButton, isComposingKey } from '@openartifactsai/ui';
import {
  BACK_TO_LATEST_LABEL,
  OPENING_VERSION_MESSAGE,
  RESTORE_THIS_LABEL,
  RESTORING_LABEL,
  TODAYS_DATA_LABEL,
  VERSION_HISTORY_LABEL,
  formatVersionDay,
} from './describe.ts';
import { restoreAndTell, useRestoreHeld } from './restore.ts';
import { returnToCurrent, useVersionHistory } from './store.ts';

/** The bar's width in root-size pixels from which it holds Restore. */
const RESTORE_ROOM_PX = 340;

/** Tells the panel whether the bar holds Restore, while the bar is there. */
function useRestoreRoom(): RefObject<HTMLDivElement | null> {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (element === null) return;
    const measure = (): void => {
      const width = (element.offsetWidth * 16) / Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      useVersionHistory.setState({ restoreInBar: width >= RESTORE_ROOM_PX });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => {
      watch.disconnect();
      useVersionHistory.setState({ restoreInBar: false });
    };
  }, []);
  return bar;
}

function escape(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
  event.preventDefault();
  returnToCurrent();
}

/** Over the page while an earlier version is on it (or on its way); null otherwise. */
export function VersionBar(): ReactNode {
  const shown = useVersionHistory((state) => state.shown);
  return shown === null ? null : <ShownVersionBar shown={shown} />;
}

function ShownVersionBar({ shown }: { shown: NonNullable<ReturnType<typeof useVersionHistory.getState>['shown']> }): ReactNode {
  const bar = useRestoreRoom();
  const inBar = useVersionHistory((state) => state.restoreInBar);
  const canRestore = useVersionHistory((state) => state.canRestore);
  const restoring = useVersionHistory((state) => state.restoring);
  const held = useRestoreHeld();
  const offered = inBar && canRestore && !held && !shown.loading && !shown.same;
  return (
    <Card
      ref={bar}
      data-uncommentable=""
      role="group"
      aria-label={VERSION_HISTORY_LABEL}
      onKeyDown={escape}
      className="@container flex items-center gap-3 py-1.5 pe-1.5 ps-3 text-[13px] text-chrome-fg"
    >
      {shown.loading ? null : (
        <span className="hidden min-w-0 truncate font-medium @min-[29rem]:block">{shown.name || formatVersionDay(shown.at)}</span>
      )}
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-chrome-muted">
        {shown.loading ? <LoaderCircle className="size-3.5 flex-none animate-spin" aria-hidden="true" /> : null}
        <span className="truncate">{shown.loading ? OPENING_VERSION_MESSAGE : TODAYS_DATA_LABEL}</span>
      </span>
      <Button className="@max-[34.75rem]:hidden" onClick={returnToCurrent}>
        {BACK_TO_LATEST_LABEL}
      </Button>
      <IconButton
        className="@min-[34.75rem]:hidden"
        label={BACK_TO_LATEST_LABEL}
        icon={<X className="size-4" aria-hidden="true" />}
        onClick={returnToCurrent}
      />
      {offered ? (
        <Button variant="primary" disabled={restoring} aria-busy={restoring || undefined} onClick={() => void restoreAndTell(shown.n)}>
          {restoring ? RESTORING_LABEL : RESTORE_THIS_LABEL}
        </Button>
      ) : null}
    </Card>
  );
}
