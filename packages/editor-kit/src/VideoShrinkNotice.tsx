/**
 * The notice that stays up while videos are being made small enough to
 * store: what is happening to the first one, how far along it is, the
 * limit, a reminder to keep the tab open, how many more are waiting, and
 * Cancel for the first one.
 */

import { useEffect, useRef, type ReactNode } from 'react';
import { toast } from '@openartifactsai/ui';
import { SHRINK_WORDS } from './video-shrink/plan.ts';
import { cancelShrink, leadingShrink, useVideoShrink, type ShrinkEntry } from './video-shrink/queue.ts';

/** The notice's first line for `job`. */
export function shrinkStatus(job: ShrinkEntry): string {
  if (job.waiting) return SHRINK_WORDS.waiting;
  if (job.phase === 'placing') return SHRINK_WORDS.placing;
  if (job.phase === 'shrinking' && job.attempt > 1) return SHRINK_WORDS.retrying;
  return SHRINK_WORDS.shrinking;
}

function Details({ job, waitingCount }: { job: ShrinkEntry; waitingCount: number }): ReactNode {
  const percent = Math.round(job.progress * 100);
  const showBar = job.phase !== 'placing' && !job.waiting;
  return (
    <span className="flex flex-col gap-1">
      {showBar ? (
        <span className="flex items-center gap-2">
          <span
            role="progressbar"
            aria-label={SHRINK_WORDS.progressLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-1 flex-1 overflow-hidden rounded-full bg-hover"
          >
            <span className="block h-full rounded-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
          </span>
          <span className="tabular-nums">{percent}%</span>
        </span>
      ) : null}
      <span>
        {SHRINK_WORDS.limit()} {SHRINK_WORDS.keepOpen}
        {waitingCount > 0 ? ` ${SHRINK_WORDS.queued(waitingCount)}` : ''}
      </span>
    </span>
  );
}

export function VideoShrinkNotice(): null {
  const jobs = useVideoShrink((state) => state.jobs);
  const toastId = useRef<string | null>(null);
  const dismissed = useRef(false);
  // While the shrunk video waits for the text box to be left, pressing Cancel would leave it (and place the video) before the click lands.
  const cancelledOnPress = useRef(false);
  const job = leadingShrink(jobs);

  useEffect(() => {
    if (!job) {
      if (toastId.current) toast.close(toastId.current);
      toastId.current = null;
      dismissed.current = false;
      return;
    }
    if (dismissed.current) return;
    const id = job.id;
    const options = {
      title: shrinkStatus(job),
      description: <Details job={job} waitingCount={jobs.length - 1} />,
      timeout: 0,
      actionProps: {
        children: SHRINK_WORDS.cancel,
        onPointerDown: () => {
          cancelledOnPress.current = job.waiting;
          if (cancelledOnPress.current) cancelShrink(id);
        },
        onPointerCancel: () => {
          cancelledOnPress.current = false;
        },
        onClick: () => {
          if (!cancelledOnPress.current) cancelShrink(id);
          cancelledOnPress.current = false;
        },
      },
      onClose: () => {
        if (toastId.current) dismissed.current = true;
        toastId.current = null;
      },
    };
    if (toastId.current) toast.update(toastId.current, options);
    else toastId.current = toast.add(options);
  }, [job, jobs.length]);

  useEffect(
    () => () => {
      if (toastId.current) toast.close(toastId.current);
    },
    [],
  );
  return null;
}
