/** The pictures taken of one embedded page at one size: which is the best there is, and when another is taken. */
import type { StillQueue, StillTurn } from './still-queue.ts';

/** From the first picture of a page to the one of it at rest, ms. */
export const AT_REST_MS = 3000;

export interface Photo<P> {
  picture: P;
  /** The page had come to rest, rather than just begun. */
  atRest: boolean;
  /** What the page could see of the screen and the person's settings. */
  look: string;
}

/** A page opened to be photographed. */
export interface OpenPage<P> {
  shoot(atRest: boolean): Promise<P | null>;
  close(): void;
}

export interface PhotoStudio<P> {
  /** `patient`: the page was tried before and took too long. */
  open(patient: boolean): OpenPage<P>;
  queue: StillQueue;
  look(): string;
  rest(ms: number): Promise<void>;
}

export interface EmbedPhotos<P> {
  best(): Photo<P> | null;
  /** Hears of each better picture from now on, and has one taken if the best is not of the page at rest as it would look now. */
  watch(better: (photo: Photo<P>) => void): () => void;
  /** Whatever is on show may look different now. */
  review(): void;
  /** For output: the best there is, or else the first one taken. `patient` gives a page that was too slow longer. */
  now(patient?: boolean): Promise<P | null>;
}

/** Whether `next` takes the place of `kept`, a picture of the same page. */
export function betterPhoto(next: { atRest: boolean; look: string }, kept: { atRest: boolean; look: string } | null): boolean {
  return next.atRest || !kept?.atRest || kept.look !== next.look;
}

export function createEmbedPhotos<P>(studio: PhotoStudio<P>): EmbedPhotos<P> {
  let best: Photo<P> | null = null;
  let sitting: { turn: StillTurn; first: Promise<P | null>; cancel(): void } | null = null;
  const watchers = new Set<(photo: Photo<P>) => void>();

  const keep = (picture: P | null, atRest: boolean): void => {
    const look = studio.look();
    if (picture === null || !betterPhoto({ atRest, look }, best)) return;
    best = { picture, atRest, look };
    for (const tell of [...watchers]) tell(best);
  };

  const sit = (awaited: boolean, patient = false): Promise<P | null> => {
    if (sitting) {
      if (awaited) sitting.turn.hurry();
      return sitting.first;
    }
    let answer: (picture: P | null) => void = () => undefined;
    const first = new Promise<P | null>((resolve) => {
      answer = resolve;
    });
    const take = async (): Promise<void> => {
      const page = studio.open(patient);
      try {
        const picture = await page.shoot(false);
        keep(picture, false);
        answer(picture);
        sitting?.turn.relax();
        // Only something that stays on show is worth the wait.
        if (picture === null || watchers.size === 0) return;
        await studio.rest(AT_REST_MS);
        if (watchers.size > 0) keep(await page.shoot(true), true);
      } finally {
        page.close();
        answer(null);
        sitting = null;
      }
    };
    sitting = { turn: studio.queue.join(take, awaited), first, cancel: () => answer(null) };
    return first;
  };

  const review = (): void => {
    if (watchers.size > 0 && !(best?.atRest && best.look === studio.look())) void sit(false);
  };

  return {
    best: () => best,
    watch(better) {
      watchers.add(better);
      review();
      return () => {
        watchers.delete(better);
        if (watchers.size > 0 || !sitting?.turn.leave()) return;
        sitting.cancel();
        sitting = null;
      };
    },
    review,
    async now(patient) {
      if (best && best.look === studio.look()) return best.picture;
      return (await sit(true, patient)) ?? best?.picture ?? null;
    },
  };
}
