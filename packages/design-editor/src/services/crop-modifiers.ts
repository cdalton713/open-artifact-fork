/** Key transitions between pointer moves should update the current drag immediately. */
export function followCropModifiers(apply: (event: PointerEvent, centered: boolean) => void) {
  const controller = new AbortController();
  let last: PointerEvent | undefined;
  const key = (e: KeyboardEvent) => {
    if (last && e.key === 'Alt' && !e.repeat) apply(last, e.altKey);
  };
  for (const name of ['keyup', 'keydown'] as const) window.addEventListener(name, key, { capture: true, signal: controller.signal });
  return {
    track(event: PointerEvent) {
      last = event;
      apply(event, event.altKey);
    },
    stop: () => controller.abort(),
  };
}
