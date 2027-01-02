/**
 * The order the objects of a drawn slide are painted in. The page holds them
 * in document order; an object beneath the rest of its container (a negative
 * `z-index`) is painted first there, with everything it holds, right after
 * the container's own background.
 */

import { pathKey, type NodePath } from '@openartifactsai/slides-core';

export interface DrawnObject {
  path: NodePath;
  beneath: boolean;
}

export function paintOrder<T extends DrawnObject>(drawn: readonly T[]): T[] {
  if (!drawn.some((object) => object.beneath)) return [...drawn];
  const places = new Map(drawn.map((object, i) => [pathKey(object.path), object.beneath ? i - drawn.length : i]));
  // Where each container on the way down to the object is painted among its siblings, then the object itself.
  const route = ({ path }: T): number[] => path.flatMap((_, depth) => places.get(pathKey(path.slice(0, depth + 1))) ?? []);
  const routes = new Map(drawn.map((object) => [object, route(object)]));
  return [...drawn].sort((a, b) => compareRoutes(routes.get(a)!, routes.get(b)!));
}

function compareRoutes(a: readonly number[], b: readonly number[]): number {
  const fork = a.findIndex((place, depth) => place !== b[depth]);
  if (fork < 0) return a.length - b.length;
  return fork < b.length ? a[fork]! - b[fork]! : 1;
}
