import { parseSceneBuilds } from '@openartifactsai/motion-core';
import type { StageMeta } from '@openartifactsai/motion-stage';

/**
 * The stage's meta as the editor keeps it. A scene report that does not read (past the most parts a film's scenes
 * can be split into, or not `{id, state}` each) is dropped, and the film is shown as one not made of scenes.
 */
export function readStageMeta(meta: StageMeta): StageMeta {
  return { ...meta, scenes: meta.scenes === null ? null : parseSceneBuilds(meta.scenes) };
}
