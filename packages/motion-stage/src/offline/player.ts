import type { PlaySeconds } from '@openartifactsai/motion-core';
import { STAGE_SANDBOX, openStagePort, stageDocument } from '../host.ts';
import type { StagePort } from '../host.ts';
import { STAGE_PROTOCOL_VERSION } from '../protocol.ts';
import type { StageFilm, StageMeta, StageToHost } from '../protocol.ts';
import type { ScorePlayer } from './audio.ts';

export interface PlayerOptions {
  container: HTMLElement;
  film: StageFilm;
  /** The stage runtime's script text. */
  runtime: string;
  audio: ScorePlayer | null;
  onStopped?: (message: string) => void;
}

export interface OfflinePlayer {
  ready: Promise<StageMeta>;
  seek(t: number): void;
  play(): void;
  pause(): void;
  toggle(): void;
  readonly playing: boolean;
  readonly time: PlaySeconds;
  /** Told when playing starts or stops, by a call or at the end. */
  onChange: (() => void) | null;
}

const played = (t: number): PlaySeconds => t as PlaySeconds;

/** A film on its own page: the stage in a sandboxed frame, a clock, and the sound it is given. */
export function mountPlayer(options: PlayerOptions): OfflinePlayer {
  const { container, film, audio } = options;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', STAGE_SANDBOX);
  frame.title = 'Video';
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0;background:transparent';
  frame.srcdoc = stageDocument(options.runtime);

  let port: StagePort | null = null;
  let meta: StageMeta | null = null;
  let seq = 0;
  let at = 0;
  let playing = false;
  let failed = false;
  let wantsPlay = false;
  /** While playing without sound: the real moment and played time it started from. */
  let started = { real: 0, t: 0 };
  let ticking = 0;
  let settle: { resolve(meta: StageMeta): void; reject(error: Error): void } = { resolve: () => undefined, reject: () => undefined };
  const ready = new Promise<StageMeta>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // A failed load is told through the console as well; an unheard rejection would only add noise.
  ready.catch(() => undefined);

  const duration = (): number => meta?.duration ?? 0;
  const show = (): void => port?.send({ type: 'render', seq: ++seq, t: played(at), playing, ...(meta?.speed ? { pace: meta.speed } : {}) });

  const tick = (): void => {
    ticking = 0;
    if (!playing) return;
    const heard = audio?.now() ?? null;
    at = heard ?? started.t + ((performance.now() - started.real) * (meta?.speed ?? 1)) / 1000;
    if (at >= duration()) {
      at = duration();
      stop();
      show();
      return;
    }
    show();
    ticking = requestAnimationFrame(tick);
  };

  const begin = (): void => {
    if (failed) return;
    if (!meta) {
      wantsPlay = true;
      return;
    }
    if (at >= duration()) at = 0;
    playing = true;
    started = { real: performance.now(), t: at };
    try {
      audio?.start(played(at), meta?.speed);
    } catch (error) {
      console.warn('the video\u2019s sound did not start: ' + String(error));
    }
    if (!ticking) ticking = requestAnimationFrame(tick);
    handle.onChange?.();
  };

  function stop(): void {
    wantsPlay = false;
    if (!playing) return;
    playing = false;
    audio?.stop();
    if (ticking) cancelAnimationFrame(ticking);
    ticking = 0;
    handle.onChange?.();
  }

  const navigation = 'The video tried to open another page, so it was stopped. Close this tab.';
  const couldNotStart = 'The video could not start.';
  const limit = [film.script, ...film.modules.map((part) => part.text)].some((code) => /\.(person|animal)\s*\(/.test(code)) ? 60 : 20;
  const startup = setTimeout(() => {
    halt('The video did not start within ' + limit + ' s, so it was stopped. Reload the page to try again.');
  }, limit * 1000);

  function halt(message: string, detail = ''): void {
    if (failed) return;
    failed = true;
    clearTimeout(startup);
    stop();
    port?.close();
    port = null;
    frame.remove();
    const code = detail ? ' The video\u2019s code reported: ' + detail.replace(/\s+/g, ' ').slice(0, 200) : '';
    settle.reject(new Error(message + code));
    options.onStopped?.(message);
  }

  const hear = (message: StageToHost): void => {
    if (failed) return;
    switch (message.type) {
      case 'hello':
        if (message.version !== STAGE_PROTOCOL_VERSION) halt(couldNotStart);
        return;
      case 'ready': {
        clearTimeout(startup);
        const loaded = message.meta;
        void (audio?.prepare(message.score, message.narration, loaded.duration, message.clips ?? []) ?? Promise.resolve())
          .catch((error: unknown) => console.warn('Could not prepare audio', error))
          .then(() => {
            if (failed) return;
            meta = loaded;
            settle.resolve(loaded);
            show();
            if (wantsPlay) begin();
          });
        return;
      }
      case 'console':
        console[message.level](message.text);
        return;
      case 'error':
        if (message.phase === 'load' && !meta) halt(couldNotStart, message.message);
        else console.error('The video\u2019s code failed at this frame.', message.message, message.stack);
        return;
      case 'link':
        // Offline playback never opens links on behalf of the animation.
        return;
      case 'navigating':
        halt(navigation);
        return;
      case 'pong':
      case 'presented':
      case 'frame':
      case 'frame-error':
      case 'texts':
      case 'layers':
      case 'looked':
      case 'clip-sound':
      case 'titles':
      case 'wrapped':
      case 'typed':
        return;
      default: {
        const never: never = message;
        void never;
      }
    }
  };

  frame.addEventListener('load', () => {
    if (failed) return;
    if (port) return halt(navigation);
    port = openStagePort(frame, hear);
    if (!port) return halt(couldNotStart);
    port.send({ type: 'load', film });
  });
  container.appendChild(frame);

  const handle: OfflinePlayer = {
    ready,
    seek(t) {
      at = Math.max(0, Math.min(duration(), Number(t) || 0));
      if (playing) {
        audio?.stop();
        started = { real: performance.now(), t: at };
        audio?.start(played(at), meta?.speed);
      }
      show();
    },
    play: begin,
    pause() {
      stop();
      show();
    },
    toggle() {
      if (playing) {
        stop();
        show();
      } else begin();
    },
    get playing() {
      return playing;
    },
    get time() {
      return played(at);
    },
    onChange: null,
  };
  return handle;
}
