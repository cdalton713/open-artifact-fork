/**
 * A page shared on the local network (frame-host's, a page artifact's): its links and guests are {@link LanSharing}'s,
 * as for the other types, and this is what a page needs besides.
 *
 * The page's script must run at another origin than the inner shell. On this computer that is a name of its own
 * (`<id>.frame.localhost`); an address on the network has no names, so while the page is shared it is served at a port
 * of its own: the inner shell at `http://<address>:<server port>/f/<page>/`, the page at `http://<address>:<own port>/`.
 * Browsers keep two ports apart as they do two sites, but for cookies: the guest's goes to both, which is how each of
 * the two knows them, and why the core checks where a guest's request comes from.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WorkspaceDirectory } from '@openartifactsai/protocol/workspace-files';
import type { ShareRole } from '@openartifactsai/protocol';
import type { SiteNetwork } from '../lan.ts';
import type { SiteShare } from '../serve.ts';
import { LanSharing, type ShareChange, type SharePerson, type ShareTarget, type ShareViewFull } from '../sharing.ts';
import { colorOf } from './core.ts';
import type { FrameLevel, FrameOrigins, FrameViewer } from './env.ts';

/** What {@link FrameSharing} takes. */
export interface FrameSharingOptions {
  id: string;
  root: string;
  /** The page's title now. */
  title(): string;
  /** The page's name in its address (`/f/<name>/`). */
  pageName: string;
  workspace?: WorkspaceDirectory | undefined;
  network: SiteNetwork;
  /** Whether a request comes from this computer. */
  local(req: IncomingMessage): boolean;
  log(line: string): void;
  /** The connections of the people who have the page open. */
  connections(): Iterable<{ viewer: FrameViewer; end(): void }>;
  /** Answers a request at the page's own origin. */
  content(req: IncomingMessage, res: ServerResponse): unknown;
}

/** What a role is on a page, as on a site: an editor writes its files, everyone reads. */
const LEVEL: Record<ShareRole, FrameLevel> = { editor: 'admin', commenter: 'view', viewer: 'view' };

/** Stands for the owner where only a guest is asked for. */
const OWNER: SharePerson = { id: 'local', name: '', role: 'owner' };

/** One page's sharing on the local network: what serve() asks of a site, and who a request is. */
export class FrameSharing implements SiteShare {
  private readonly options: FrameSharingOptions;
  private readonly lan: LanSharing;
  private readonly target: ShareTarget;
  /** Requests that came in at the page's own port: a guest's, never the owner's. */
  private readonly own = new WeakSet<IncomingMessage>();
  /** Who each request is, so one request is one person from its first check to its last. */
  private readonly asked = new WeakMap<IncomingMessage, FrameViewer | null>();
  readonly sharing: SiteShare['sharing'];

  constructor(options: FrameSharingOptions) {
    this.options = options;
    this.target = {
      id: options.id,
      root: options.root,
      type: 'f',
      token: options.pageName,
      get title() {
        return options.title();
      },
      ...(options.workspace ? { workspace: options.workspace } : {}),
    };
    this.lan = new LanSharing({
      network: options.network,
      log: options.log,
      isLocal: (req) => !this.own.has(req) && options.local(req),
      clients: () => [...options.connections()].map(({ viewer, end }) => ({ viewer: { id: viewer.id, role: viewer.network ?? 'owner' }, end })),
      content: () => async (req, res) => {
        this.own.add(req);
        await options.content(req, res);
      },
    });
    this.sharing = { linkRole: (token) => this.lan.linkRole(token) };
  }

  // ---- what serve() asks (SiteShare) ---------------------------------------------------------------------------------

  get listening(): boolean {
    return this.lan.listening;
  }

  start(): Promise<void> {
    return this.lan.attach(this.target);
  }

  shareView(): ShareViewFull {
    return this.lan.view(this.options.id);
  }

  share(change: ShareChange): Promise<ShareViewFull> {
    return this.lan.change(this.options.id, change);
  }

  /** The page closed: it stays shared in its folder, for the next time it is opened. */
  close(): void {
    this.lan.detach(this.options.id);
  }

  // ---- who a request is, and where it came --------------------------------------------------------------------------

  /** Whether a request is this computer's owner's. */
  isOwner(req: IncomingMessage): boolean {
    return this.lan.isLocal(req);
  }

  /** The guest a request is, by the cookie they joined with, while the page is shared and their link holds; else null. */
  guest(req: IncomingMessage): FrameViewer | null {
    let guest = this.asked.get(req);
    if (guest === undefined) {
      const person = this.lan.viewerOf(this.target, req, OWNER);
      guest = person && person.role !== 'owner' ? guestOf(person.id, person.name, person.role) : null;
      this.asked.set(req, guest);
    }
    return guest;
  }

  /** The people the page is shared with now. */
  members(): FrameViewer[] {
    return this.lan.members(this.options.id).flatMap((person) => (person.role === 'owner' ? [] : [guestOf(person.id, person.name, person.role)]));
  }

  /**
   * The origins a request from the network is answered with: this computer's address (or name) as the browser had it,
   * the server's port for the inner shell and the page's own for the page. null: a request from this computer.
   */
  originsOf(req: IncomingMessage): FrameOrigins | null {
    if (this.isOwner(req)) return null;
    // Its Host was checked where it came in: an address listened on, or a name of this computer.
    const name = String(req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
    const at = `${name}:${this.options.network.port}`;
    const content = `http://${name}:${this.lan.contentPort(this.options.id)}`;
    return { shell: `http://${at}`, shellOrigins: [`http://${at}`], content, connectSrc: [`ws://${at}`], frameSrc: content };
  }

  /** `/s/<token>`: the join page. */
  link(req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
    return this.lan.handleLink(req, res, token);
  }

  /** The answer to someone the page is not shared with. */
  denied(req: IncomingMessage, res: ServerResponse, page: boolean): void {
    this.lan.denied(req, res, page, "'none'");
  }
}

function guestOf(id: string, name: string, role: ShareRole): FrameViewer {
  return {
    id,
    name,
    email: null,
    avatarUrl: null,
    color: colorOf(id),
    level: LEVEL[role],
    guest: true,
    canComment: role !== 'viewer',
    // What a guest is shown, their browser has already: a page may save it for them.
    canExport: true,
    network: role,
  };
}
