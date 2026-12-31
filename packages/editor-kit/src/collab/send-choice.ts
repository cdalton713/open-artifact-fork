/**
 * Whether a new comment starts with "Send to {agent}" ticked: as the person last left the box, kept in their browser.
 * Nothing kept: not ticked.
 */
import { storedJson } from '../stash.ts';

export interface SendChoice {
  last(): boolean;
  keep(send: boolean): void;
}

/** The choice for every artifact, or, with `artifact`, that artifact's own, which leaves the others' as they are. */
export function sendChoice(artifact?: string): SendChoice {
  const stored = storedJson<boolean>(`open-artifacts:comment-send-to-agent${artifact ? `:${artifact}` : ''}`, (value) => value === true);
  return { last: () => stored.read() ?? false, keep: (send) => stored.write(send) };
}
