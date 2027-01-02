import { useLayoutEffect } from 'react';
import { create } from 'zustand';
import { screenQuotas, type RequestedUnderlays, type UnderlayCount } from '../lib/eraser-cuts.ts';

const none: UnderlayCount = { singles: 0, groups: 0 };
const requests = new Map<string, RequestedUnderlays>();
const useQuotas = create<ReadonlyMap<string, UnderlayCount>>(() => new Map());

function allocate(id: string, request?: Omit<RequestedUnderlays, 'held'>): void {
  const previous = useQuotas.getState();
  const held = requests.get(id)?.held ?? 0;
  requests.delete(id);
  if (request) requests.set(id, { ...request, held });
  const next = screenQuotas(requests);
  for (const [name, count] of next) {
    const before = previous.get(name);
    const entry = requests.get(name);
    if (before && before.singles === count.singles && before.groups === count.groups) next.set(name, before);
    if (entry) entry.held = count.singles;
  }
  useQuotas.setState(next, true);
}

export function useUnderlays(id: string, rank: number, singles: number, groups: number, passive = false): UnderlayCount {
  useLayoutEffect(() => {
    if (passive) return;
    if (singles || groups) allocate(id, { rank, singles, groups });
    else if (requests.has(id)) allocate(id);
  }, [id, rank, singles, groups, passive]);
  useLayoutEffect(() => () => { if (!passive && requests.has(id)) allocate(id); }, [id, passive]);
  return useQuotas(state => state.get(id) ?? none);
}
