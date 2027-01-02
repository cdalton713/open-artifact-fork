/** Pre-rolling clips stay seekable, but do not block a snapshot or supply pixels. */
export function clipHidden(video: HTMLVideoElement): boolean {
  return Reflect.get(video, '__filmOff') === true ||
    (video.parentElement?.style.visibility === 'hidden' && video.closest('[data-film-placed]') !== null);
}
