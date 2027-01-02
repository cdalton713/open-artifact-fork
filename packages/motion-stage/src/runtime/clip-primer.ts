import { retryPendingClip } from './video-sync.ts';

type VideoGenerator = new (options: { kind: 'video' }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> };

const Generator = (globalThis as typeof globalThis & { MediaStreamTrackGenerator?: VideoGenerator }).MediaStreamTrackGenerator;
const Frame = typeof VideoFrame === 'function' ? VideoFrame : undefined;
const sceneRoots = new Set<HTMLElement>();
let attempted = false;

export function noteClipRoot(root: HTMLElement): void {
  sceneRoots.add(root);
}

function clips(stage: HTMLElement): Set<HTMLVideoElement> {
  const seen = new Set(stage.querySelectorAll('video'));
  for (const root of sceneRoots) for (const clip of root.querySelectorAll('video')) seen.add(clip);
  return seen;
}

export const hasClips = (stage: HTMLElement): boolean =>
  !!stage.querySelector('video') || [...sceneRoots].some((root) => root.querySelector('video') !== null);

/** A generated frame starts the browser's video pipeline, including in a background export tab. */
async function startStream(generator: VideoGenerator, frame: typeof VideoFrame): Promise<void> {
  const sink = document.createElement('video');
  const track = new generator({ kind: 'video' });
  const writer = track.writable.getWriter();
  const waiting = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    sink.muted = true;
    const failed = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 3000);
      const feed = async () => {
        const blank = new frame(new Uint8Array(16), { codedWidth: 2, codedHeight: 2, timestamp: 0, format: 'RGBX' });
        try {
          await writer.write(blank);
        } finally {
          blank.close();
        }
      };
      sink.addEventListener('loadstart', () => void feed().catch(resolve), { once: true, signal: waiting.signal });
    });
    sink.srcObject = new MediaStream([track]);
    await Promise.race([sink.play().catch(() => undefined), failed]);
  } finally {
    clearTimeout(timer);
    waiting.abort();
    sink.srcObject = null;
    writer.releaseLock();
    track.stop();
  }
}

export async function primeClips(stage: HTMLElement, videoAssets: boolean): Promise<void> {
  if (attempted || !Generator || !Frame || (!videoAssets && !hasClips(stage))) return;
  attempted = true;
  const started = startStream(Generator, Frame).catch(() => undefined).then(async () => {
    if (document.hidden) await Promise.all([...clips(stage)].map(retryPendingClip));
  }).catch(() => undefined);
  if (!document.hidden) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, 3000); });
  await Promise.race([started, deadline]);
  clearTimeout(timer);
}
