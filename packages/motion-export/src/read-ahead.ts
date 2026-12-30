/** Watch only while a video is being made. Pointer activity and keyboard shortcuts need the next turn. */
export function requestsInSequence(target: EventTarget, signal: AbortSignal, allowed: () => boolean): () => boolean {
  let quietAfter = -Infinity;
  let previous = -Infinity;
  const input = (): void => { quietAfter = performance.now() + 2_000; };
  for (const event of ['pointerdown', 'pointermove', 'keydown', 'wheel']) {
    target.addEventListener(event, input, { capture: true, passive: true, signal });
  }
  return () => {
    const time = performance.now();
    const consecutive = time - previous < 500;
    previous = time;
    return consecutive && !signal.aborted && time > quietAfter && allowed();
  };
}

/** A ready bitmap can finish synchronously. Let input messages through before drawing another. */
export function betweenFrames(signal: AbortSignal): () => Promise<void> {
  const channel = new MessageChannel();
  let resume: (() => void) | undefined;
  const done = (): void => {
    resume?.();
    resume = undefined;
  };
  channel.port1.onmessage = done;
  signal.addEventListener('abort', () => {
    done();
    channel.port1.close();
    channel.port2.close();
  }, { once: true });
  return () => new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    resume = resolve;
    channel.port2.postMessage(null);
  });
}
