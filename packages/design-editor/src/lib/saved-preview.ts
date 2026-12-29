import type { BoardBoot } from '@openartifactsai/dc';

/** Version history supplies one complete file, even for an empty version. A navigation ends its access to the version. */
export function savedPreview(frame: HTMLIFrameElement, boot: BoardBoot, markup: string, dismiss: () => void): () => void {
  let loaded = false;
  const dispose = () => {
    frame.removeEventListener('load', onLoad);
    if (frame.__dcBoot === boot) delete frame.__dcBoot;
  };
  function onLoad() {
    if (loaded) {
      dispose();
      dismiss();
      return;
    }
    loaded = true;
    // The static runtime has read its entire source. A reload must not reconnect to this version.
    if (frame.__dcBoot === boot) delete frame.__dcBoot;
  }
  frame.style.pointerEvents = 'none';
  frame.addEventListener('load', onLoad);
  frame.__dcBoot = boot;
  frame.srcdoc = markup;
  return dispose;
}
