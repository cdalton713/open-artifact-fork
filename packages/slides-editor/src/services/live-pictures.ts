/**
 * Pictures of the live artifacts on slides, for downloads and prints. The host takes them: it opens each artifact again
 * out of sight, so what is not saved yet is not in them, and it can't where this computer has no browser for it. What
 * becomes of a slide with and without its pictures is in lib/live-pictures.ts.
 */

import { blobToDataUrl, canvasBlob, decodePicture } from '@openartifactsai/export-kit';
import { walkNodes, type Slide } from '@openartifactsai/slides-core';
import { cardDestination, isCard, type CardNode } from '../lib/cards.ts';
import { gatherPictures, pictureAsks, withPictures, type PictureAsk, type ShownArtifact, type TakePicture } from '../lib/live-pictures.ts';
import { cardHost, cardInfo } from './linked-artifacts.ts';
import { maybeSession } from './session.ts';

/** Device pixels of a picture for each pixel of the slide. */
const SCALE = 1.5;
/** A PNG whose address is longer than this is kept as a JPEG. */
const PNG_MAX = 2_000_000;
const JPEG_QUALITY = 0.92;

const FOR_DOWNLOADS = { atOnce: 6, withinMs: 25_000 };
const FOR_PRINT = { atOnce: 4, withinMs: 25_000 };
/** How long a picture taken for a print is good for the next one. */
const KEPT_MS = 60_000;

interface Entry { slide: Slide }

async function asJpeg(png: Blob): Promise<string | undefined> {
  const picture = await decodePicture(png);
  if (!picture) return undefined;
  const canvas = Object.assign(document.createElement('canvas'), { width: picture.width, height: picture.height });
  const context = canvas.getContext('2d');
  if (!context) return undefined;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0);
  const jpeg = await canvasBlob(canvas, 'image/jpeg', JPEG_QUALITY);
  return jpeg ? blobToDataUrl(jpeg) : undefined;
}

const takePicture: TakePicture = async ({ href, width, height }, timeoutMs, signal) => {
  const artifact = maybeSession()?.artifact;
  if (!artifact?.picture) throw new Error('This host takes no pictures.');
  const png = await artifact.picture(href, { width, height, scale: SCALE, timeoutMs, signal });
  const address = await blobToDataUrl(png);
  return address.length > PNG_MAX ? (await asJpeg(png)) ?? address : address;
};

const destinationOf = ({ artifact }: CardNode) => cardDestination(artifact, cardHost(true), cardInfo(artifact.href));

function shownArtifact(node: CardNode): ShownArtifact | undefined {
  const [info, destination] = [cardInfo(node.artifact.href), destinationOf(node)];
  return info && destination && { title: info.title, opens: destination.href };
}

/** The pictures to take; none where the host takes no pictures. */
function asksOf(entries: readonly Entry[]): PictureAsk[] {
  if (!maybeSession()?.artifact.picture) return [];
  return pictureAsks(entries.map(({ slide }) => slide), (node) => destinationOf(node)?.frame !== undefined);
}

const drawn = <T extends Entry>(entries: readonly T[], pictures: ReadonlyMap<string, string>): T[] =>
  entries.map((entry) => {
    const slide = withPictures(entry.slide, pictures, shownArtifact);
    return slide === entry.slide ? entry : { ...entry, slide };
  });

/** The slides of a download, their live artifacts as pictures. */
export async function withLivePictures<T extends Entry>(entries: readonly T[], signal?: AbortSignal): Promise<T[]> {
  return drawn(entries, await gatherPictures(asksOf(entries), takePicture, { ...FOR_DOWNLOADS, signal }));
}

const kept = new Map<string, string>();
/** The pictures on their way, each with the round that brings it. */
const coming = new Map<string, Promise<unknown>>();

const keepPicture: TakePicture = async (ask, timeoutMs, signal) => {
  const picture = await takePicture(ask, timeoutMs, signal);
  kept.set(ask.key, picture);
  setTimeout(() => kept.delete(ask.key), KEPT_MS);
  return picture;
};

/** The slides with the pictures taken for a print in the last minute. */
export const withKeptPictures = <T extends Entry>(entries: readonly T[]): T[] => drawn(entries, kept);

/** Starts taking the pictures a print still needs. They go on coming after the print has stopped waiting, for the next one. */
export function takeForPrint(entries: readonly Entry[]): Promise<unknown> {
  const needed = asksOf(entries).filter(({ key }) => !kept.has(key));
  const asks = needed.filter(({ key }) => !coming.has(key));
  if (asks.length) {
    const round = gatherPictures(asks, keepPicture, FOR_PRINT).then(() => {
      for (const { key } of asks) coming.delete(key);
    });
    for (const { key } of asks) coming.set(key, round);
  }
  return Promise.all(needed.map(({ key }) => coming.get(key)));
}

export function holdsLiveArtifact({ slide }: Entry): boolean {
  let found = false;
  walkNodes(slide, (node) => {
    if (isCard(node) && node.artifact.live) found = true;
    return found ? false : undefined;
  });
  return found;
}
