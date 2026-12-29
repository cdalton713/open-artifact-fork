import { MEETING_INPUT, type BoardContent, type SyncChangeEvent } from '@openartifactsai/whiteboard-core';

/** A resumed meeting can start speaking again without a new section arriving. */
export function meetingNotices() {
  let speaking = false;
  let digest: string | undefined;
  return (step: BoardContent['meeting'], now: number) => {
    const recent = step?.at !== undefined && !step.finished && Math.abs(now - step.at) < 300_000;
    const active = recent && !step?.paused;
    const started = active && !speaking;
    const section = recent && step?.digest !== digest ? step?.latest : undefined;
    digest = step?.digest;
    speaking = active;
    return { started, section };
  };
}

export interface MeetingEvents {
  changed(event: SyncChangeEvent): void;
  recheck(): void;
  stop(): void;
}

/** Preserve sequence numbers while a layout would replace the card being edited. */
export function meetingEvents(held: () => boolean, apply: (event: SyncChangeEvent) => void): MeetingEvents {
  const waiting: SyncChangeEvent[] = [];
  let retry: ReturnType<typeof setTimeout> | undefined;

  function deliver(): void {
    clearTimeout(retry);
    if (waiting.length === 0) return;
    if (held()) retry = setTimeout(deliver, 250);
    else waiting.splice(0).forEach(apply);
  }

  return {
    changed(event) {
      if (waiting.length || Object.keys(event.changes).some(path => MEETING_INPUT.test(path))) {
        waiting.push(event);
        deliver();
      } else apply(event);
    },
    recheck: () => queueMicrotask(deliver),
    stop() {
      waiting.length = 0;
      clearTimeout(retry);
    },
  };
}
