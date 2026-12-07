/**
 * Players for views other than the one on show: a board of the grid, a still of a tile, a ratio warmed up before it is
 * shown. Each is a stage of its own with no sound, loading the view's documents as the main player would.
 */

import { decodeFilm, playSeconds, type PlaySeconds } from '@openartifactsai/motion-core';
import type { StageFilm, StageMeta } from '@openartifactsai/motion-stage';
import runtime from 'virtual:motion-stage-runtime';
import { applyFilmRecords } from '../engine/applied-film.ts';
import { filmStageFaces } from '../engine/film-faces.ts';
import { readFilmRecords } from '../engine/records.ts';
import { buildStageFilm, stageKey } from '../engine/stage-film.ts';
import { StageController } from '../engine/stage-controller.ts';
import { PREVIEW_STAGE_TITLE } from '../engine/words.ts';
import { assetBytes, assetUrl } from '../host/assets.ts';
import { pageFontsIo } from '../host/fonts.ts';
import type { FilmDocuments } from '../host/live-film.ts';

/** The stage film a view's documents make, and a key that changes when it does; `null` when there is no film yet. */
export async function viewStageFilm(documents: FilmDocuments): Promise<{ film: StageFilm; key: string } | null> {
  const film = decodeFilm(documents);
  if (film.script.trim() === '') return null;
  const records = readFilmRecords(film);
  const applied = applyFilmRecords(film, records);
  const fonts = await filmStageFaces(applied.script, applied.modules, pageFontsIo);
  const { stageFilm } = await buildStageFilm(film, { script: applied.script, modules: applied.modules, faces: fonts.faces }, 'final', {
    bytes: assetBytes,
    url: assetUrl,
  });
  return { film: stageFilm, key: stageKey(film) };
}

/** A soundless player of one view in a container of the page's. */
export class Follower {
  readonly #stage: StageController;
  #key: string | null = null;
  #token = 0;
  #meta: StageMeta | null = null;
  readonly #listeners = new Set<(meta: StageMeta | null) => void>();

  constructor(container: HTMLElement) {
    this.#stage = new StageController({
      runtime,
      title: PREVIEW_STAGE_TITLE,
      events: {
        ready: (message) => {
          this.#meta = message.meta;
          for (const listener of [...this.#listeners]) listener(message.meta);
        },
        error: (phase) => {
          if (phase !== 'load') return;
          this.#meta = null;
          for (const listener of [...this.#listeners]) listener(null);
        },
      },
    });
    this.#stage.attach(container);
  }

  /** Loads the view's documents unless they make the film on show already. */
  async show(documents: FilmDocuments): Promise<void> {
    const token = ++this.#token;
    const built = await viewStageFilm(documents);
    if (token !== this.#token || built === null || built.key === this.#key) return;
    this.#key = built.key;
    // The film shown until now is not the one loading: nothing is ready until the stage says so.
    this.#meta = null;
    this.#stage.load(built.film);
  }

  get meta(): StageMeta | null {
    return this.#meta;
  }

  onMeta(listener: (meta: StageMeta | null) => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  /** Shows the moment `t` (held within the film). */
  render(t: PlaySeconds, playing: boolean): void {
    if (!this.#stage.live) return;
    const duration = this.#meta?.duration ?? 0;
    this.#stage.render(playSeconds(Math.min(Math.max(0, t), duration)), playing);
  }

  /** A still of the moment `t` as an SVG URL, `width` pixels wide; `null` when there is none. */
  async still(t: PlaySeconds, width: number): Promise<string | null> {
    const meta = this.#meta;
    if (meta === null || !this.#stage.live) return null;
    try {
      const frame = await this.#stage.pullFrame({
        t,
        scale: width / meta.width,
        smallMedia: true,
        readFx: false,
        smooth: false,
      });
      return URL.createObjectURL(new Blob([frame.svg], { type: 'image/svg+xml' }));
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.#token++;
    this.#stage.dispose();
    this.#listeners.clear();
  }
}

/** Where a still is taken: a little past a third of the film. */
export const STILL_AT = 0.35;

/** The moment of the film a still shows. */
export const stillTime = (meta: StageMeta): PlaySeconds => playSeconds(meta.duration * STILL_AT);
