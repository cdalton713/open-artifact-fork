/**
 * Pictures of an artifact as a live card on a slide shows it, for what the slide becomes outside the editor.
 *
 * A page an artifact is framed in shows it differently from its own page (a deck one slide at a time, a board without its
 * tools), and the Shell tells the two apart by whether it is framed. So the browser opens a page of the daemon's with
 * nothing on it but that frame, at an address that is random, serves the one picture and ends with it.
 */

import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ARTIFACT_PICTURE_MAX_PIXELS, ARTIFACT_PICTURE_MAX_SCALE, ARTIFACT_PICTURE_MAX_SIDE, INLINE_VIEW_FRAGMENT, OpenArtifactsError, SHELL_FRAME_NAME, shellPath,
  type ArtifactRecord, type TypeApiArtifactPictureRequest,
} from '@openartifactsai/protocol';
import type { SnapshotRequest } from '@openartifactsai/server-sdk/snapshot';

const FRAMED_PAGES_PATH = '/__card/';

/** Browsers running at once: each is a whole Chrome. */
const AT_ONCE = 3;

/** A place in an artifact, as an address may carry it. */
const PLACE = /^#[A-Za-z0-9_.~:@+=%&/-]{1,200}$/;

/** The Shell has its artifact on screen: its page's frame is there, without the cover it loads under. */
const DRAWN = `(() => {
  const shell = frames[0].document;
  return !!shell.querySelector('iframe[name="${SHELL_FRAME_NAME}"]') && !shell.querySelector('[data-shell-loading]');
})()`;

/** The address a card frames an artifact at, to read, at the place its link names. */
export function cardAddress({ id, type }: Pick<ArtifactRecord, 'id' | 'type'>, link: string): string {
  const place = /#.*$/s.exec(link)?.[0] ?? '';
  const hash = PLACE.test(place) ? place : type === 'slides' || type === 'data' ? INLINE_VIEW_FRAGMENT : '';
  return `${shellPath(id)}?toolbar=0&ask=0&open_artifacts_card=read${hash}`;
}

/** The size asked for, or a refusal. */
export function pictureSize(asked: Partial<TypeApiArtifactPictureRequest>): { width: number; height: number; scale: number } {
  const [width, height, scale] = [Math.round(Number(asked.width)), Math.round(Number(asked.height)), Number(asked.scale ?? 1)];
  const side = (n: number): boolean => n >= 1 && n <= ARTIFACT_PICTURE_MAX_SIDE;
  if (!side(width) || !side(height) || !(scale >= 0.5 && scale <= ARTIFACT_PICTURE_MAX_SCALE)) {
    throw new OpenArtifactsError('invalid_argument', `width and height: 1 to ${ARTIFACT_PICTURE_MAX_SIDE} CSS pixels; scale: 0.5 to ${ARTIFACT_PICTURE_MAX_SCALE}.`);
  }
  return { width, height, scale: Math.min(scale, Math.sqrt(ARTIFACT_PICTURE_MAX_PIXELS / (width * height))) };
}

/** Loads a page and answers its PNG and what its `read` gave (`snapshotPageAndRead` with a Chrome). */
export type Camera = (request: SnapshotRequest) => Promise<{ png: Buffer; read: unknown }>;

export class CardPictures {
  readonly #origin: () => string;
  /** The frame each open page holds, by its token. */
  readonly #pages = new Map<string, string>();
  readonly #waiting: Array<() => void> = [];
  #running = 0;

  constructor(origin: () => string) {
    this.#origin = origin;
  }

  /** Answers a request for one of the pages; false when the path is not one's. */
  handle(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
    if (!pathname.startsWith(FRAMED_PAGES_PATH)) return false;
    req.resume();
    const address = this.#pages.get(pathname.slice(FRAMED_PAGES_PATH.length));
    if (!address || req.method !== 'GET') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Not found');
      return true;
    }
    res
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'" })
      .end(`<!doctype html><style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style><iframe src="${address.replace(/&/g, '&amp;')}"></iframe>`);
    return true;
  }

  /** Takes a picture of the artifact framed at `address` ({@link cardAddress}). One nobody waits for any more is not started. */
  async take(address: string, size: { width: number; height: number; scale: number }, camera: Camera, gone: AbortSignal): Promise<Buffer> {
    while (this.#running >= AT_ONCE) await new Promise<void>((next) => this.#waiting.push(next));
    this.#running += 1;
    const token = randomBytes(24).toString('base64url');
    try {
      if (gone.aborted) throw new OpenArtifactsError('timeout', 'The page stopped waiting for the picture.');
      this.#pages.set(token, address);
      const { png, read } = await camera({
        url: `${this.#origin()}${FRAMED_PAGES_PATH}${token}`, ...size,
        ready: DRAWN, read: DRAWN, settleMs: 500, stillMs: 8000, timeoutMs: 30_000,
      });
      if (read !== true) throw new OpenArtifactsError('unavailable', 'The artifact did not open in time to take its picture.');
      return png;
    } finally {
      this.#pages.delete(token);
      this.#running -= 1;
      this.#waiting.shift()?.();
    }
  }
}
