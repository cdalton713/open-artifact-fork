/**
 * What a snapshot's viewer ({@link FrameViewer.snapshot}) may do on a page: read it, and nothing else. The one who
 * looks is an agent (a visit of the `snapshot` action on this computer, a snapshot address on a site), so the page
 * draws as it is while nothing is written, nobody is told, and no model or agent is asked, whatever the viewer's level.
 *
 * Rules only: the core (core.ts) asks them, on this computer and on a site alike.
 */

import { FrameError } from './files.ts';

/**
 * What a snapshot's viewer may call. Anything else is refused with the code a viewer who may not do it gets
 * ({@link snapshotRefusal}); a capability the page was not granted answers as it always does.
 */
const READS: ReadonlySet<string> = new Set([
  'db.get',
  'db.query',
  'artifact.metadata',
  'artifact.search',
  'artifact.sync',
  'assets.list',
  'user.me',
  'user.profile',
  'user.email',
  'user.profiles',
  'user.access',
  'user.search',
  'permissions.state',
  'permissions.request',
  'comments.list',
  'comments.canSendToAgent',
  'comments.agentStatus',
  'room.peers',
  'room.canSendToAgentSession',
]);
const REFUSED = 'This is a snapshot of the page: it only reads, and nothing is written.';

/** What each refused capability answers: the code the contract gives a viewer who may not (`embed`: its own word). */
const REFUSAL_CODES: Readonly<Record<string, string>> = { db: 'invalid_argument', embed: 'snapshot', artifact: 'not_writer', assets: 'not_writer', comments: 'forbidden' };

/** Why a snapshot's viewer may not call `cap.method`, or null: it only reads. */
export function snapshotRefusal(cap: string, method: string): FrameError | null {
  return READS.has(`${cap}.${method}`) ? null : new FrameError(REFUSAL_CODES[cap] ?? 'not_permitted', REFUSED);
}

/**
 * The inner shell's own POSTs other than capability calls (`/api/frame/<name>`), for a snapshot's viewer: an upload, a
 * title, the agent and its activity are answered as for a viewer who may not. Null: the core answers.
 */
export function snapshotShellAnswer(name: string): { status: number; body: Record<string, unknown> } | null {
  switch (name) {
    case 'upload':
      return { status: 200, body: { error: { code: 'not_granted', message: REFUSED } } };
    case 'title':
      return { status: 200, body: { applied: false } };
    case 'activity':
      return { status: 200, body: { working: false, available: false } };
    case 'agent':
      return { status: 403, body: { error: { code: 'forbidden', message: REFUSED } } };
    default:
      return null;
  }
}
