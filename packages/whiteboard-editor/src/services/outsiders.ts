/**
 * Whether people from outside can open this board, or have changed it. While they can, no page shown in place of
 * its link card reads the board: what it read could leave with them, and what they wrote could steer the page.
 */

import { hearOutsiders } from '../lib/outsiders.ts';
import { useLinkConnections } from '../state/link-connections.ts';
import { maybeSession } from './session.ts';

/** Follows the host's word on it. */
export function followOutsiders(): () => void {
  return hearOutsiders(maybeSession()?.artifact ?? undefined, (isolated) => useLinkConnections.setState({ isolated }));
}
