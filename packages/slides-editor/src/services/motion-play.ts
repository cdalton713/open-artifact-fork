/**
 * Puts an element's own animations where the show is: held on their first
 * frame, playing, or at their end (loops play on). The editor calls it, and
 * the standalone HTML player carries its source text: keep it self-contained.
 */
export function playMotion(element: HTMLElement, animation: string, how: 'wait' | 'play' | 'end'): void {
  element.style.animation = '';
  void element.offsetWidth;
  element.style.animation = animation;
  if (how === 'wait') element.style.animationPlayState = 'paused';
  if (how !== 'end') return;
  for (const running of element.getAnimations()) {
    if (running.effect?.getComputedTiming().endTime !== Infinity) running.finish();
  }
}
