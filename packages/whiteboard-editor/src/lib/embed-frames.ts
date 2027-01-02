interface FrameSource {
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(id: number): void;
  performance: Pick<Performance, 'now'>;
  setTimeout(run: () => void, delay: number): number;
  clearTimeout(id: number): void;
}

/** Serialized into the isolated frame. Keep the native handles so cancellation works in both modes. */
export function installEmbedFrames(source: FrameSource): (out: boolean) => void {
  if (typeof source.requestAnimationFrame !== 'function' || typeof source.cancelAnimationFrame !== 'function') return () => {};
  const request = source.requestAnimationFrame.bind(source);
  const cancel = source.cancelAnimationFrame.bind(source);
  const time = source.performance.now.bind(source.performance);
  const schedule = source.setTimeout.bind(source);
  const clear = source.clearTimeout.bind(source);
  const waiting = new Map<number, FrameRequestCallback>();
  let away = false;
  let timer: number | undefined;
  let nativeAt = -Infinity;
  let stamp = -Infinity;
  let frameTime = -Infinity;

  function watch(): void {
    if (away && waiting.size) {
      timer ??= schedule(tick, 33);
    } else if (timer !== undefined) {
      clear(timer);
      timer = undefined;
    }
  }

  function tick(): void {
    timer = undefined;
    const now = time();
    if (away && now - nativeAt >= 250) {
      frameTime = now;
      for (const [id, draw] of [...waiting]) {
        if (!waiting.delete(id)) continue;
        cancel(id);
        try { draw.call(source, now); } catch { /* Other frames can still draw. */ }
      }
    }
    watch();
  }

  source.requestAnimationFrame = draw => {
    if (typeof draw !== 'function') return request(draw);
    const id = request(timestamp => {
      if (!waiting.delete(id)) return;
      nativeAt = time();
      if (timestamp !== stamp) {
        frameTime = timestamp > frameTime ? timestamp : nativeAt;
        stamp = timestamp;
      }
      watch();
      draw.call(source, frameTime);
    });
    waiting.set(id, draw);
    watch();
    return id;
  };
  source.cancelAnimationFrame = id => {
    waiting.delete(id);
    cancel(id);
    watch();
  };
  return hidden => {
    away = hidden;
    watch();
  };
}

/** A hidden document can have a zero-sized viewport while its host still has a layout box. */
export function shotSize(root: { clientWidth: number; clientHeight: number }, target: { width: number; height: number; boxWidth?: number; boxHeight?: number }): [number, number] {
  return [root.clientWidth || target.boxWidth || target.width, root.clientHeight || target.boxHeight || target.height];
}
