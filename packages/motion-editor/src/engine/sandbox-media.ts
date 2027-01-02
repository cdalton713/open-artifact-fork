import type { StageFilm, StageAsset } from '@openartifactsai/motion-stage';
import { previousRecordingPart } from '@openartifactsai/motion-core';
import { fileAtUrl } from '../footage/files.ts';

/** Give the beginning of each recording priority, independent of how the store ordered its files. */
export function readInPartOrder<T>(assets: readonly StageAsset[], read: (asset: StageAsset) => Promise<T>): Promise<T[]> {
  const clips = new Map(assets.filter((asset) => asset.mime.startsWith('video/')).map((asset) => [asset.name, asset]));
  const jobs = new Map<StageAsset, Promise<T>>();
  function start(asset: StageAsset): Promise<T> {
    const active = jobs.get(asset);
    if (active) return active;
    const before = previousRecordingPart(asset.name);
    const earlier = before && clips.get(before);
    const job = earlier ? start(earlier).then(() => read(asset)) : read(asset);
    jobs.set(asset, job);
    return job;
  }
  return Promise.all(assets.map(start));
}

/** A sandbox cannot serialize a canvas after drawing a movie from a different origin.
 * Pass file handles as blobs through the stage port, and let that frame mint its own URLs.
 */
export async function mediaForSandbox(film: StageFilm, signal: AbortSignal): Promise<StageFilm> {
  const read = async (asset: StageAsset): Promise<StageAsset | null> => {
    signal.throwIfAborted();
    if (!asset.url || asset.url.startsWith('data:') || !/^(video|audio)\//.test(asset.mime)) return asset;
    const { url, ...rest } = asset;
    const local = fileAtUrl(url);
    if (local) return { ...rest, media: local };
    if (new URL(url, location.href).origin !== location.origin) return null;
    try {
      const response = await fetch(url, { credentials: 'same-origin', signal });
      if (response.ok) return { ...rest, media: await response.blob() };
    } catch {
      signal.throwIfAborted();
    }
    return null;
  };
  const assets = await readInPartOrder(film.assets, read);
  return { ...film, assets: assets.filter((asset): asset is StageAsset => asset !== null) };
}
