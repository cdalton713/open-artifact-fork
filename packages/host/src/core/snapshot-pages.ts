/**
 * A page's snapshot addresses (`Artifact {action: "call", name: "snapshot"}` over MCP) on the frame engine, shared by
 * the two sites: who such an address shows the page as, and the page host it opens.
 *
 * A page runs on two hosts (`page-host.ts`). The snapshot token opens the inner shell and says when it ends; the page
 * host it leads to is a host name alone, which says nothing. A person's own is for as long as their access lasts. A
 * snapshot's must end with its address, so it is one of its own, held here (in memory, no longer than the address)
 * with the claims it was opened with. Whoever asks for a page host this does not hold is not a snapshot's reader. After
 * a restart, or an eviction, the inner shell's next request opens it again, under the same name.
 *
 * Pure (Web Crypto only).
 */

import type { CurrentAccess } from './authz/access.ts';
import { frameColorOf } from './frame-people.ts';
import { snapshotPageOpaque } from './page-host.ts';
import { checkPageToken, type PageTokenClaims } from './page-token.ts';

/** Whether a token is a snapshot address of a page as it is now: not a chat card's (none frames a page), nor a version's. */
export function isPageSnapshot(claims: PageTokenClaims): boolean {
  return claims.s === 1 && claims.c !== 1 && claims.v === undefined;
}

/** Whether snapshot claims still hold at `now` (their end is final: no grace). */
const lasts = (claims: PageTokenClaims, now: Date): boolean => checkPageToken(claims, { artifact: claims.a, grantsVersion: claims.gv, epoch: claims.ep, now, use: 'api' }).ok;

/** The page hosts of snapshot addresses that have not ended. */
export class SnapshotPages {
  readonly #keys: readonly string[];
  /** `<artifact> <opaque>` → the claims it was opened with. */
  readonly #held = new Map<string, PageTokenClaims>();

  constructor(keys: readonly string[]) {
    this.#keys = keys;
  }

  /** The opaque part of the address's page host, which {@link held} knows from now until the address ends. */
  async open(claims: PageTokenClaims, now: Date): Promise<string> {
    for (const [key, other] of this.#held) if (!lasts(other, now)) this.#held.delete(key);
    const opaque = await snapshotPageOpaque(this.#keys, claims.a, { kind: claims.k, id: claims.p }, claims.ep, claims.exp);
    this.#held.set(`${claims.a} ${opaque}`, claims);
    return opaque;
  }

  /** The claims a page host was opened with; null when it is not a snapshot's, or its address ended. */
  held(artifact: string, opaque: string, now: Date): PageTokenClaims | null {
    const claims = this.#held.get(`${artifact} ${opaque}`);
    return claims && lasts(claims, now) ? claims : null;
  }
}

/** Who a snapshot address shows a page as, for the frame core: the agent that asked, with no more than a viewer's say. */
export function snapshotViewer(claims: PageTokenClaims) {
  return {
    id: claims.p,
    name: claims.n,
    email: null,
    avatarUrl: null,
    color: frameColorOf(claims.p),
    level: 'view' as const,
    guest: true,
    canComment: false,
    canAskAgent: false,
    canExport: false,
    snapshot: true,
  };
}

/** The access `framePeople` lists a page's people by for a snapshot: as an anonymous visitor's, the owner alone. */
export function snapshotAccess<T extends CurrentAccess>(access: T): T {
  return { ...access, principal: { kind: 'anonymous' } };
}
