import type { AgentCapability } from '@openartifactsai/runtime';

export interface RoomOffer {
  refresh(): void;
  stop(): void;
}

/** A status pushed during a slow request supersedes that request. */
export function roomOffer(agent: Pick<AgentCapability, 'status' | 'onStatus'>, show: (available: boolean) => void): RoomOffer {
  let sequence = 0;
  let shown = 0;
  const accept = (id: number, value: boolean): void => {
    if (id > shown) {
      shown = id;
      show(value);
    }
  };
  const end = agent.onStatus(status => accept(++sequence, status.available));
  return {
    refresh() {
      const id = ++sequence;
      void agent.status().then(status => accept(id, status.available), () => accept(id, false));
    },
    stop() {
      shown = Infinity;
      end();
    },
  };
}
