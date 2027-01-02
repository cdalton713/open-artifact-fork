/**
 * `GET /api/open-artifacts.events`: the Library's event stream (`LibraryEvent`s as server-sent events) for the
 * artifacts this request's principals may see, fed by `HostEvents`.
 *
 * The principals are the signed-in person (or agent), plus each link guest whose cookie the request carries, of an
 * artifact's link or a library folder's (the Shell of a guest listens too; none with `OA_GUESTS=false`), plus
 * anonymous (public artifacts). An event about an
 * artifact goes out when one of them may open it now; an artifact the stream knew that nobody of them may open any
 * more goes out as `removed`.
 *
 * Who a connection is for ({@link libraryAudienceOf}) and what it is told ({@link LibraryFeed}) do not depend on how it
 * is connected: the route here writes server-sent events, and a platform may serve the same feed over a WebSocket
 * (Cloudflare's hub, for a page whose boot says `cloud.eventSocket`).
 */

import { artifactIdOfLabel, type LibraryEvent } from '@openartifactsai/protocol';
import { principalRef, type AccessCache, type PrincipalRef } from '../authz/access.ts';
import { authenticate, FOLDER_GUEST_COOKIE, guestsOn, MAX_FOLDER_GUEST_COOKIES } from '../auth/session.ts';
import { httpError, parseCookies, type Ctx, type Router } from '../http.ts';
import type { Catalog } from '../catalog/catalog.ts';
import type { HostEvents } from '../events.ts';
import type { UserPrincipal } from '../types.ts';
import type { AppServices } from './services.ts';
import { personOf } from './views.ts';

/** How often a comment keeps the connection open through proxies, ms. */
export const HEARTBEAT_MS = 25_000;

const GUEST_COOKIE = /^(?:__Host-)?oa_guest_(art-[a-z0-9-]+)$/i;

/**
 * What the event stream needs of its context: the events and the access cache besides the base. Narrower than
 * `AppCtx`, so a platform can serve the stream where the rest of the app services are not (Cloudflare: its site hub).
 */
export type EventStreamCtx = Ctx<Pick<AppServices, 'events' | 'access'>>;

/** The principals of a request (see the module comment), and the person among them. */
async function principalsOf(request: Request, ctx: EventStreamCtx): Promise<{ refs: PrincipalRef[]; person: UserPrincipal | null }> {
  const auth = await authenticate(request, ctx);
  if (auth.invalid.includes('bearer')) throw httpError('unauthorized', 'The access token is expired, revoked or unknown.', { status: 401 });
  const refs: PrincipalRef[] = [principalRef(auth.principal)];
  // Guest cookies count only while the site lets guests in (`OA_GUESTS`).
  if ((auth.principal.kind === 'anonymous' || auth.principal.kind === 'user') && guestsOn(ctx.config)) {
    for (const name of Object.keys(parseCookies(request.headers.get('cookie')))) {
      const label = GUEST_COOKIE.exec(name)?.[1];
      const id = label ? artifactIdOfLabel(label) : null;
      if (!id) continue;
      const guest = await authenticate(request, ctx, { artifactId: id });
      if (guest.principal.kind === 'guest') refs.push(principalRef(guest.principal));
    }
    let folders = 0;
    for (const name of Object.keys(parseCookies(request.headers.get('cookie')))) {
      const rest = FOLDER_GUEST_COOKIE.exec(name)?.[1];
      if (!rest || ++folders > MAX_FOLDER_GUEST_COOKIES) continue;
      const guest = await authenticate(request, ctx, { folderId: `fld_${rest}` });
      const principal = guest.principal;
      if (principal.kind === 'guest' && !refs.some((r) => r.kind === 'guest' && r.id === principal.id)) refs.push(principalRef(principal));
    }
  }
  if (!refs.some((r) => r.kind === 'anonymous')) refs.push({ kind: 'anonymous', id: 'anonymous' });
  return { refs, person: personOf(auth.principal) };
}

/** Who a Library connection is for. Plain values: a platform may keep them while the connection is quiet. */
export interface LibraryAudience {
  refs: PrincipalRef[];
  /** Whether someone signed in is among them (only they have folders). */
  person: boolean;
}

/** The audience of a request, and the artifacts its connection starts out knowing: the person's library, and the guests' artifacts. */
export async function libraryAudienceOf(request: Request, ctx: EventStreamCtx): Promise<{ audience: LibraryAudience; known: Set<string> }> {
  const { refs, person } = await principalsOf(request, ctx);
  const known = new Set<string>();
  if (person) {
    const query = { id: person.id, email: person.email ?? null, emailVerified: person.emailVerified === true, ...(person.groups ? { groups: person.groups } : {}) };
    for (const row of await ctx.catalog.listArtifactsFor(query)) known.add(row.id);
  }
  for (const ref of refs) {
    if (ref.kind !== 'guest') continue;
    const guest = await ctx.catalog.getGuest(ref.id);
    if (!guest) continue;
    // A folder link's guest knows what is in the folder.
    if (guest.artifactId.startsWith('fld_')) for (const id of await ctx.catalog.folderSubtreeArtifacts(guest.artifactId)) known.add(id);
    else known.add(guest.artifactId);
  }
  return { audience: { refs, person: person !== null }, known };
}

/** What a {@link LibraryFeed} needs of its context. */
export interface LibraryFeedCtx {
  events: Pick<HostEvents, 'on'>;
  access: Pick<AccessCache, 'role'>;
  catalog: Pick<Catalog, 'getArtifacts' | 'askOf'>;
  log(line: string): void;
}

export interface LibraryFeedOptions {
  audience: LibraryAudience;
  /** The artifacts the connection knows; changed as it learns of one and loses one. */
  known: Set<string>;
  send(event: LibraryEvent): void;
  /** `known` changed. */
  learned?(): void;
  /** Work for the connection was begun: settles when it is done. */
  working?(work: Promise<void>): void;
}

/** What one Library connection is told of the host's events, from its making until {@link LibraryFeed.close}. */
export class LibraryFeed {
  readonly #ctx: LibraryFeedCtx;
  readonly #options: LibraryFeedOptions;
  readonly #unsubscribe: Array<() => void>;
  #closed = false;
  #queue: Promise<void> = Promise.resolve();

  constructor(ctx: LibraryFeedCtx, options: LibraryFeedOptions) {
    this.#ctx = ctx;
    this.#options = options;
    const { audience, known } = options;
    this.#unsubscribe = [
      ctx.events.on('artifact-touched', ({ id, author, paths }) => this.#offer(id, { type: 'artifacts/changed', id, author, paths })),
      ctx.events.on('artifact-changed', ({ id }) => this.#offer(id, { type: 'artifacts/changed', id })),
      ctx.events.on('access-changed', ({ id }) => this.#offer(id, { type: 'artifacts/changed', id })),
      // Only what the connection lists: a picture gives nobody an artifact.
      ctx.events.on('thumbnails-changed', ({ ids }) => {
        for (const id of ids) if (known.has(id)) this.#offer(id, { type: 'artifacts/changed', id });
      }),
      // A folder changed: a signed-in person's page reads its folders again (it lists only those it may see). Not
      // told to a connection without a person: a guest or an anonymous visitor has no folders.
      ctx.events.on('folders-changed', () => {
        if (audience.person) this.#send({ type: 'folders/changed' });
      }),
      // Where a request sent from the artifact stands on its owner's computer: the Ask pane follows its own by id. The
      // owner's own connections also hear what was typed and answered; nobody else's do.
      ctx.events.on('request-state', ({ id, request, kind, state }) => {
        const event = { type: 'request/state' as const, artifactId: id, id: request, kind, state };
        this.#offer(id, event, kind === 'request' ? async () => ({ ...event, ...(await ctx.catalog.askOf(id, request)) }) : undefined);
      }),
      // The owner's computer came or went: their artifacts this connection knows change (their `agent`, the Ask pane's
      // words), or only the named ones when it said something new of who has them. Said only of artifacts it may see, so
      // nobody else learns when someone is online.
      ctx.events.on('agent-changed', ({ userId, artifacts }) => {
        const ids = artifacts ? artifacts.filter((id) => known.has(id)) : [...known];
        if (!ids.length) return;
        const work = ctx.catalog
          .getArtifacts(ids)
          .then((rows) => {
            for (const [id, row] of rows) if (row.ownerUser === userId) this.#offer(id, { type: 'artifacts/changed', id });
          })
          .catch((error: unknown) => this.#failed(error));
        options.working?.(work);
      }),
    ];
  }

  /** The connection ended: nothing more is sent. */
  close(): void {
    this.#closed = true;
    for (const off of this.#unsubscribe.splice(0)) off();
  }

  #failed(error: unknown): void {
    this.#ctx.log(`events: ${error instanceof Error ? error.message : String(error)}`);
  }

  #send(event: LibraryEvent): void {
    if (!this.#closed) this.#options.send(event);
  }

  /**
   * Sends the event when one of the principals may see the artifact; `removed` when the connection loses it.
   * `forOwner`: what is sent instead when the person of the connection is the one the artifact belongs to.
   */
  #offer(id: string, event: LibraryEvent, forOwner?: () => Promise<LibraryEvent>): void {
    const { audience, known, learned, working } = this.#options;
    this.#queue = this.#queue
      .then(async () => {
        if (this.#closed) return;
        let visible = false;
        let owner = false;
        for (const ref of audience.refs) {
          const access = await this.#ctx.access.role(id, ref);
          if (access && access.artifact.trashedAt === null) {
            visible = true;
            // Not by the role: a site admin's is `owner` on every artifact.
            owner = ref.kind === 'user' && ref.id === access.artifact.ownerUser;
            break;
          }
        }
        if (visible) {
          if (!known.has(id)) {
            known.add(id);
            learned?.();
          }
          this.#send(owner && forOwner ? await forOwner() : event);
        } else if (known.delete(id)) {
          learned?.();
          this.#send({ type: 'artifacts/changed', id, removed: true });
        }
      })
      .catch((error: unknown) => this.#failed(error));
    working?.(this.#queue);
  }
}

/** Registers `GET /api/open-artifacts.events`. */
export function eventRoutes<C extends EventStreamCtx>(router: Router<C>): void {
  router.get('/api/open-artifacts.events', async (request, ctx) => {
    const { audience, known } = await libraryAudienceOf(request, ctx);
    const encoder = new TextEncoder();
    let feed: LibraryFeed | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let closed = false;
    const end = (): void => {
      closed = true;
      feed?.close();
      if (timer) clearInterval(timer);
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const close = (): void => {
          if (closed) return;
          end();
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        };
        const send = (text: string): void => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            close();
          }
        };
        feed = new LibraryFeed(ctx, { audience, known, send: (event) => send(`data: ${JSON.stringify(event)}\n\n`) });
        timer = setInterval(() => send(': ping\n\n'), HEARTBEAT_MS);
        request.signal.addEventListener('abort', close, { once: true });
        if (request.signal.aborted) close();
        send(': hello\n\n');
      },
      cancel: end,
    });
    return new Response(stream, {
      headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
    });
  });
}
