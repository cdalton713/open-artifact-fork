/**
 * The frame core on this computer: frame-host's environment
 * ({@link localFrameEnv}) and its Node HTTP adapter ({@link FrameSite}).
 *
 * Everything a hosted site has no use for, or that a Worker lacks, is here
 * and only here: the type folder and the client folder read from disk (with
 * the link checks), `fs.watch` on both folders, `os.userInfo` for the owner's
 * name, `stripTypeScriptTypes` for the client scripts run from source,
 * `import.meta.url` for where they are, and `IncomingMessage` /
 * `ServerResponse` / `createReadStream` for requests. A request from this
 * computer is the owner's; one from the network, a guest's the page is shared
 * with ({@link FrameSharing}), or refused. But for the visit of
 * a `snapshot` (frame/snapshot-action.ts): its inner shell is loaded at
 * `/snapshot/<credential>/`, which the site claims only while that visit lasts
 * ({@link FrameSite.beginSnapshot}), and every request under it is a read-only
 * viewer nobody else sees (no writes, no presence, no event but `hello`).
 */

import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, unwatchFile, watch, watchFile } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as nodeModule from 'node:module';
import { userInfo } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { Site, SiteContext, StreamResponse } from '../serve.ts';
import { SHARE_LINK } from '../sharing.ts';
import { FrameCore, MARKER_FILE, colorOf, pageDeclaration, storedFile, touchAuthor } from './core.ts';
import { readDeclaration, type Declaration } from './declaration.ts';
import { FRAME_MCP_ROUTES, FRAME_MEDIA_ROUTES, FRAME_SAMPLE_ROUTES } from '@openartifactsai/protocol';
import type { FrameMcpService } from './mcp-relay.ts';
import type { TypeApi } from '../daemon.ts';
import type { FrameArtifacts, FrameEmbeds, FrameEnv, FrameFile, FrameMediaService, FrameReply, FrameRequest, FrameSampleService, FrameSampleStream, FrameTypeSource, FrameViewer } from './env.ts';
import { FrameError, LINK_GUARD, staysInside } from './files.ts';
import { FolderChanges } from './folder-changes.ts';
import { FrameSharing } from './network.ts';
import type { FrameEvent } from './wire.ts';

/**
 * Where the browser scripts and the shell page are: `$OPEN_ARTIFACTS_FRAME_CLIENT_DIR`,
 * else `client/` beside this module (src/frame/client from source, or
 * dist/daemon/frame-host/client beside the bundle).
 */
export const CLIENT_DIR = process.env.OPEN_ARTIFACTS_FRAME_CLIENT_DIR || join(dirname(fileURLToPath(import.meta.url)), 'client');

/**
 * When the artifact folder is looked through for what `fs.watch` did not tell ({@link FolderChanges}), each so many ms
 * after the one before, from the watch's start: the system sets a watch up in the background (FSEvents on macOS), and
 * never tells of a write made before that.
 */
const ARM_RESCAN_MS: readonly number[] = [300, 1_200];
/** And how often after that, ms: under load the system drops what it has to tell. */
const RESCAN_MS = 3_000;

/** What {@link mountFrameSite} takes: serve()'s context, plus the type folder. */
export interface FrameSiteContext extends SiteContext {
  /** The type folder (default `OPEN_ARTIFACTS_TYPE_DIR`, else the working directory). */
  typeDir?: string;
  /**
   * Page mode, for a page type (`openArtifacts.style: "page"`): the page is the artifact's own `index.html`, in its root,
   * which it may replace (`artifact.publish(html)`), and its capabilities are the ones `.artifact.json` declares (the
   * agent's `capabilities`), never the page's own `// artifact.json` block.
   */
  page?: boolean;
  /**
   * Sent on every response of the page's own origin (its index.html, its files, the type's `artifact-type/`
   * files): frame-host gives a restricted type's pages `installedTypeCsp` (`OPEN_ARTIFACTS_TYPE_RESTRICTED=1`),
   * which keeps them to their own origin and the manifest's `openArtifacts.network`. Absent: no policy.
   */
  contentSecurityPolicy?: string | null;
  /** The same origin grant used to construct the restricted page's policy. */
  allowedNetworkOrigins?: readonly string[];
  /** Page mode: the capabilities the page may have at most ({@link FrameEnv.capabilityLimit}). Absent: no limit. */
  capabilityLimit?: readonly string[] | null;
  /**
   * The type's root is not trusted (installed, or a project not trusted yet): the inner shell frames the page with
   * `RESTRICTED_FRAME_SANDBOX` (no popups, no top navigation) and opens no link to another site for it. Absent: no
   * sandbox, as before.
   */
  restricted?: boolean;
}

// ---- snapshot visits -----------------------------------------------------------------------------------------------

/** A snapshot visit's inner shell: `/snapshot/<credential>/…` on the shell's origin. */
const SNAPSHOT_PATH = /^\/snapshot\/([A-Za-z0-9_-]{32})(\/[^?]*)?(\?.*)?$/;
/** The requests (`IncomingMessage`) of a snapshot visit, with its viewer: what {@link localFrameEnv} answers for them. */
const snapshotRequests = new WeakMap<object, FrameViewer>();

/** The owner, as every request on this computer is. */
export function localUser(): FrameViewer {
  let name = 'You';
  try {
    name = userInfo().username || name;
  } catch {
    // no passwd entry
  }
  return { id: 'local', name, avatarUrl: null, color: colorOf('local'), email: null, level: 'owner', guest: false, canComment: true };
}

function typeConfig(typeDir: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(join(typeDir, 'artifact-type.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** A fingerprint of what the type serves: index.html and artifact-type/ (names, sizes, times). */
function typeFingerprint(typeDir: string): string {
  const hash = createHash('sha256');
  try {
    hash.update(readFileSync(join(typeDir, 'index.html')));
  } catch {
    hash.update('-');
  }
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > 8) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name.startsWith('.')) continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path, `${rel}/${e.name}`, depth + 1);
      else if (e.isFile()) {
        try {
          const st = statSync(path);
          hash.update(`\n${rel}/${e.name}\0${st.size}\0${st.mtimeMs}`);
        } catch {
          // gone
        }
      }
    }
  };
  walk(join(typeDir, 'artifact-type'), 'artifact-type', 0);
  return hash.digest('hex').slice(0, 16);
}

/** The type folder on disk. */
export function localTypeSource(typeDir: string): FrameTypeSource {
  const own = join(typeDir, 'artifact-type');
  return {
    label: typeDir,
    fingerprint: () => typeFingerprint(typeDir),
    declaration: () => readDeclaration(typeDir),
    manifest: () => typeConfig(typeDir),
    indexHtml: () => {
      try {
        return readFileSync(join(typeDir, 'index.html'), 'utf8');
      } catch {
        return null;
      }
    },
    file: (rel) => {
      const file = join(typeDir, rel);
      // A link in artifact-type/ to a file outside it is not served (a project's folder is anyone's).
      if (!file.startsWith(own + sep) || !staysInside(own, file)) return null;
      return storedFile(file);
    },
  };
}

const stripped = new Map<string, { mtimeMs: number; code: string }>();

/**
 * A client file only a build makes (the comment views, comments.js and
 * comments.css): beside the bundle, or, from source, in the repository's
 * built frame-host client folder.
 */
function builtClientFile(name: string): string {
  const here = join(CLIENT_DIR, name);
  if (existsSync(here)) return here;
  return join(CLIENT_DIR, '..', '..', '..', '..', '..', 'dist', 'daemon', 'frame-host', 'client', name);
}

/** A TypeScript file with its types stripped by Node, kept until the file changes. */
function scriptFromSource(file: string): string {
  const st = statSync(file);
  const have = stripped.get(file);
  if (have && have.mtimeMs === st.mtimeMs) return have.code;
  const strip = (nodeModule as unknown as { stripTypeScriptTypes?: (code: string, options?: { mode?: string }) => string }).stripTypeScriptTypes;
  if (typeof strip !== 'function') throw new Error('this Node cannot strip TypeScript; build the client scripts (node scripts/build.mjs --only frame).');
  const code = strip(readFileSync(file, 'utf8'), { mode: 'strip' });
  stripped.set(file, { mtimeMs: st.mtimeMs, code });
  return code;
}

/** `import { a, b as c } from '…'` and `import '…'`, the only two ways a client file takes a value from another. */
const CLIENT_IMPORT = /^import\s*(?:\{([^}]*)\}\s*from\s*)?'([^']+)';?[ \t]*$/gm;
const CLIENT_EXPORT = /^export (?=(?:async function|function|const|class)\b\*?\s*([\w$]+))/gm;

/** The file an import of a client file names: beside it, or a module of this repository's packages. */
function importedFile(from: string, specifier: string): string {
  return specifier.startsWith('.') ? join(dirname(from), specifier) : fileURLToPath(import.meta.resolve(specifier));
}

/**
 * A client script from source with what it imports, joined into one classic script as a build bundles it: every file
 * once, after the files it imports, each in a function of its own that returns its exports. A client file exports
 * functions, constants and classes where it declares them, and imports them by name.
 */
export function clientScriptFromSource(entry: string): string {
  const parts: string[] = [];
  const names = new Map<string, string>();
  const open = new Set<string>();
  const add = (file: string): string => {
    const known = names.get(file);
    if (known) return known;
    if (open.has(file)) throw new Error(`${file} imports itself through another client file.`);
    open.add(file);
    const exported: string[] = [];
    const body = scriptFromSource(file)
      .replace(CLIENT_IMPORT, (_line, bindings: string | undefined, specifier: string) => {
        const from = add(importedFile(file, specifier));
        const taken = (bindings ?? '').split(',').map((name) => name.trim().replace(/\s+as\s+/, ': ')).filter(Boolean);
        return taken.length ? `const { ${taken.join(', ')} } = ${from};` : '';
      })
      .replace(CLIENT_EXPORT, (_line, name: string) => {
        exported.push(name);
        return '';
      });
    open.delete(file);
    const name = `module${names.size}`;
    names.set(file, name);
    parts.push(`const ${name} = (() => {\n${body}\nreturn { ${exported.join(', ')} };\n})();`);
    return name;
  };
  add(entry);
  return `(() => {\n'use strict';\n${parts.join('\n')}\n})();\n`;
}

/** The client scripts served from source when no build has made them (imports.js is a module, which stays as it is). */
const SOURCE_SCRIPTS = new Set(['runtime.js', 'page.js', 'print.js', 'markdown.js', 'review.js', 'translate.js', 'shell.js', 'imports.js', 'sample.js', 'mcp.js', 'mcp-shell.js']);

/** The client folder: the built scripts, or, from source, the .ts with its types stripped. */
function localClientFile(name: string): FrameFile | null {
  if (SOURCE_SCRIPTS.has(name)) {
    const built = join(CLIENT_DIR, name);
    try {
      if (statSync(built).isFile()) return storedFile(built);
    } catch {
      // not built: from source
    }
    const source = join(CLIENT_DIR, name.replace(/\.js$/, '.ts'));
    const body = Buffer.from(name === 'imports.js' ? scriptFromSource(source) : clientScriptFromSource(source), 'utf8');
    return { size: body.length, mtimeMs: null, body };
  }
  // media-shell.js imports the protocol's code (it runs only on a site, from the build): never from source.
  if (name === 'comments.js' || name === 'comments.css' || name === 'media-shell.js') return storedFile(builtClientFile(name));
  return storedFile(join(CLIENT_DIR, name));
}

/** What {@link localFrameEnv} takes besides serve()'s context. */
export interface LocalFrameOptions {
  typeDir: string;
  page: boolean;
  contentSecurityPolicy: string | null;
  allowedNetworkOrigins?: readonly string[];
  restricted: boolean;
  capabilityLimit?: readonly string[] | null;
}

/** A page's connector calls through the daemon's Type API, when there is a daemon to ask. */
function daemonMcp(daemon: TypeApi | null | undefined): FrameMcpService | undefined {
  if (!daemon?.available) return undefined;
  return {
    start: (body, signal) => daemon.mcpPageStream(body, signal),
    tools: (body) => daemon.mcpPageTools(body),
    describe: (body) => daemon.mcpPageDescribe(body),
    app: (body) => daemon.mcpPageApp(body),
    state: (id, view) => daemon.mcpPageState(id, view),
  };
}

/** A page's media calls through the daemon's Type API, when there is a daemon to ask. */
function daemonMedia(daemon: TypeApi | null | undefined): FrameMediaService | undefined {
  if (!daemon?.available) return undefined;
  return {
    start: (body, signal) => daemon.mediaStream(body, signal),
    limits: (id) => daemon.mediaLimits(id),
    provenance: (id, ref) => daemon.mediaProvenance(id, ref),
  };
}

/** `sample` through the daemon's Type API, when there is a daemon to ask. */
function daemonSample(daemon: TypeApi | null | undefined): FrameSampleService | undefined {
  if (!daemon?.available) return undefined;
  return {
    start: (body, signal) => daemon.sampleStream(body, signal),
    tool: (body) => daemon.sampleTool(body),
    limits: (query) => daemon.sampleLimits(query),
    state: (id) => daemon.sampleState(id),
    shellUrl: (id) => daemon.artifact(id).then((a) => (typeof a.view_url === 'string' && /^https?:\/\//i.test(a.view_url) ? a.view_url : null)),
  };
}

/**
 * `embed`'s lookups through the daemon's Type API (`artifact.info`, asked as artifact `id`), when there is a daemon to
 * ask: an answer without an id (a daemon from before embeds) names nothing. The request is not read: only the owner is
 * granted `embed` here (never a guest of the network), and every artifact on this computer is theirs.
 */
function daemonEmbeds(daemon: TypeApi | null | undefined, id: string): FrameEmbeds | undefined {
  if (!daemon?.available) return undefined;
  return {
    resolve: async (link) => {
      const found = (await daemon.artifactInfo(id, [link])).artifacts?.[link];
      return found && typeof found.id === 'string' && found.id ? { id: found.id, type: found.type, title: found.title } : null;
    },
  };
}

/** The daemon's outlines (`artifact.outline`), for `artifacts`. A daemon from before them answers an error: nothing is read. */
function daemonArtifacts(daemon: TypeApi | null | undefined, id: string): FrameArtifacts | undefined {
  if (!daemon?.available) return undefined;
  return { outline: async (link) => (await daemon.artifactOutline(id, link)).outline ?? null };
}

/**
 * frame-host's environment: this computer, its owner, the type folder, the client folder, `fs.watch`; `sharing`: and the
 * guests on the network the page is shared with.
 */
export function localFrameEnv(root: string, ctx: SiteContext, options: LocalFrameOptions, type: FrameTypeSource = localTypeSource(options.typeDir), sharing: FrameSharing | null = null): FrameEnv {
  if (!ctx.contentOrigin) throw new FrameError('no_content_origin', 'frame-host needs serve({contentHosts: true}) and an art_ artifact id.', 500);
  const contentOrigin = ctx.contentOrigin;
  const port = new URL(contentOrigin).port;
  const owner = localUser();
  const { typeDir, page } = options;
  const log = (line: string): void => ctx.log?.(line);
  /** Who a request is: the owner's own computer, a guest, or nobody (null). A call the server makes itself is the owner's. */
  const personOf = (req: FrameRequest): FrameViewer | null => {
    if (!req.peer || !sharing) return owner;
    const peer = req.peer as IncomingMessage;
    return sharing.isOwner(peer) ? owner : sharing.guest(peer);
  };
  return {
    id: ctx.id,
    title: ctx.title,
    ...(ctx.pageName ? { pageName: ctx.pageName } : {}),
    log,
    origins: {
      shell: `http://127.0.0.1:${port}`,
      shellOrigins: [`http://127.0.0.1:${port}`, `http://localhost:${port}`],
      content: contentOrigin,
      connectSrc: [`ws://127.0.0.1:${port}`, `ws://localhost:${port}`],
      frameSrc: `http://*.frame.localhost:${port}`,
    },
    // A snapshot visit's request (marked by FrameSite.handle) is its own read-only viewer.
    viewer: (req) => {
      const person = (req.peer ? snapshotRequests.get(req.peer) : undefined) ?? personOf(req);
      if (!person) throw new FrameError('not_granted', 'This page is not shared with you.', 403);
      return person;
    },
    // The page's address carries no token here: its reader is who asks for it (read-only, as the core treats it: the
    // page's origin answers GET and HEAD only, a snapshot's visit included).
    reader: personOf,
    pageOrigin: () => contentOrigin,
    // By name through the daemon's port (`<label>.type.localhost:<port>`, `<id>.frame.localhost:<port>`): the inner
    // shell and the page on that port, and only they, for this request.
    originsFor: (req) => {
      const shared = req.peer ? sharing?.originsOf(req.peer as IncomingMessage) : null;
      if (shared) return shared;
      const named = ctx.namedOrigins?.(req.headers.host) ?? null;
      if (!named) return null;
      if (named.outer) {
        return {
          shell: named.shell, shellOrigins: [named.shell],
          content: named.content, outer: [named.outer],
          connectSrc: [named.shell.replace(/^https:/, 'wss:')], frameSrc: named.content,
        };
      }
      const port = new URL(named.shell).port;
      return {
        shell: named.shell,
        shellOrigins: [named.shell],
        content: named.content,
        connectSrc: [named.shell.replace(/^http:/, 'ws:')],
        frameSrc: `http://*.frame.localhost${port ? `:${port}` : ''}`,
      };
    },
    withholdIdentity: false,
    people: () => [owner, ...(sharing?.members() ?? [])].map(({ id, name, email, avatarUrl, color, level, guest }) => ({ id, name, email, avatarUrl, color, level, ...(guest ? { guest } : {}) })),
    admit: (req) => ctx.local(req.peer as IncomingMessage) || !!sharing?.guest(req.peer as IncomingMessage),
    type,
    client: { file: localClientFile },
    watch: (on) => {
      const watchers: { close(): void }[] = [];
      const changes = new FolderChanges(root);
      try {
        const w = watch(root, { recursive: true }, (event, name) => {
          if (!name) return;
          // A folder's own 'change' is its times or attributes (Windows reports one when the folder is only listed);
          // what changed in it comes by its own name.
          if (event === 'change' && isFolder(join(root, String(name)))) return;
          const rel = String(name).split(sep).join('/');
          changes.heard(rel);
          on.artifact(rel);
        });
        w.on('error', () => {});
        watchers.push(w);
      } catch (error) {
        log(`watch: ${(error as Error)?.message ?? error}`);
      }
      // What the watcher never tells: soon after it starts, and every few seconds.
      let timer: NodeJS.Timeout;
      const rescan = (after: readonly number[]): void => {
        const from = performance.now();
        for (const rel of changes.next()) on.artifact(rel);
        // A folder of very many files is looked through less often: at most a fiftieth of the time goes to it.
        const pause = after[0] ?? Math.max(RESCAN_MS, 50 * (performance.now() - from));
        timer = setTimeout(rescan, pause, after.slice(1)).unref();
      };
      timer = setTimeout(rescan, ARM_RESCAN_MS[0], ARM_RESCAN_MS.slice(1)).unref();
      watchers.push({ close: () => clearTimeout(timer) });
      // The directory watcher can miss a page's first write or a rename
      // replacing its declaration. Neither needs another request from the page.
      if (page) {
        for (const name of [MARKER_FILE, 'index.html']) {
          const file = join(root, name);
          const changed = () => on.artifact(name);
          watchFile(file, { persistent: false, interval: 500 }, changed);
          watchers.push({ close: () => unwatchFile(file, changed) });
        }
      }
      // The type folder: a page type serves neither index.html nor artifact-type/ (its pages are the artifacts' own).
      if (!page) {
        try {
          const w = watch(typeDir, { recursive: true }, (_event, name) => on.type(name ? String(name).split(sep).join('/') : null));
          w.on('error', () => {});
          watchers.push(w);
        } catch (error) {
          log(`watch type: ${(error as Error)?.message ?? error}`);
        }
      }
      return {
        close: () => {
          for (const w of watchers) {
            try {
              w.close();
            } catch {
              // already closed
            }
          }
        },
      };
    },
    restricted: options.restricted,
    // A restricted type here is somebody else's (installed, or a project not trusted yet).
    outsideLinks: !options.restricted,
    contentSecurityPolicy: options.contentSecurityPolicy,
    allowedNetworkOrigins: options.allowedNetworkOrigins,
    ...(options.capabilityLimit ? { capabilityLimit: options.capabilityLimit } : {}),
    page,
    guard: LINK_GUARD,
    imports: ctx.workspace,
    debug: () => !!process.env.OPEN_ARTIFACTS_FRAME_DEBUG,
    daemon: ctx.daemon,
    // Without a daemon there is nothing a page could have been allowed.
    beforeGuestPublish: async (viewer) => {
      if (ctx.daemon?.available) await ctx.daemon.guestPublish(ctx.id, touchAuthor(viewer));
    },
    sample: daemonSample(ctx.daemon),
    mcp: daemonMcp(ctx.daemon),
    media: daemonMedia(ctx.daemon),
    embeds: daemonEmbeds(ctx.daemon, ctx.id),
    artifacts: daemonArtifacts(ctx.daemon, ctx.id),
    agentHook: ctx.agentHook,
    ...(ctx.agentName !== undefined ? { agentName: ctx.agentName } : {}),
    ...(ctx.agentWakesIdle !== undefined ? { agentWakesIdle: ctx.agentWakesIdle } : {}),
  };
}

/** Mounts one artifact folder. Throws when the type folder carries no declaration or the server has no content hosts. */
export async function mountFrameSite(root: string, ctx: FrameSiteContext): Promise<FrameSite> {
  const typeDir = resolve(ctx.typeDir ?? process.env.OPEN_ARTIFACTS_TYPE_DIR ?? process.cwd());
  const page = ctx.page === true;
  const type = localTypeSource(typeDir);
  const declaration = page ? pageDeclaration(resolve(root)) : type.declaration();
  if (!declaration) throw new FrameError('not_frame_type', `${typeDir}/index.html has no // artifact.json declaration.`, 500);
  // A page artifact can be shared on the network; a type's own page, not yet.
  let site: FrameSite | null = null;
  const pageName = ctx.pageName ?? randomBytes(18).toString('base64url');
  const sharing = page
    ? new FrameSharing({
        id: ctx.id,
        root: resolve(root),
        title: () => site?.title || ctx.title || 'Page',
        pageName,
        workspace: ctx.workspace,
        network: ctx.network,
        local: (req) => ctx.local(req),
        log: (line) => ctx.log?.(line),
        connections: () => site?.connections ?? [],
        content: (req, res) => site?.content(req, res),
      })
    : null;
  const env = localFrameEnv(resolve(root), { ...ctx, pageName }, {
    typeDir, page, restricted: ctx.restricted === true,
    contentSecurityPolicy: ctx.contentSecurityPolicy || null,
    allowedNetworkOrigins: ctx.allowedNetworkOrigins,
    ...(page && ctx.capabilityLimit ? { capabilityLimit: ctx.capabilityLimit } : {}),
  }, type, sharing);
  site = new FrameSite(resolve(root), typeDir, declaration, env, sharing, ctx.workspace);
  return site;
}

/** Whether `path` is a folder now (false when it is gone). */
function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// ---- the Node HTTP adapter -----------------------------------------------------------------------------------------

/** A request as plain data (the core's), keeping the `IncomingMessage` for the environment. */
function plainRequest(req: IncomingMessage): FrameRequest {
  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v.join(', ') : v;
  return { method: req.method ?? 'GET', url: req.url ?? '/', headers, body: (limit) => readBody(req, limit), peer: req };
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new FrameError('too_large', `The request is over ${limit} bytes.`, 413));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolvePromise(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Writes the core's answer; a stored file is streamed. */
function sendReply(req: IncomingMessage, res: ServerResponse, reply: FrameReply): void {
  req.resume?.();
  res.writeHead(reply.status, reply.headers);
  const body = reply.body;
  if (body === null) return void res.end();
  if (body instanceof Uint8Array) return void res.end(body);
  createReadStream(body.path)
    .on('error', () => res.destroy())
    .pipe(res);
}

/** A response carried over a WebSocket (serve()'s `StreamResponse`), not an HTTP one. */
const overSocket = (res: ServerResponse | StreamResponse): res is StreamResponse => 'ws' in res;

/** One open artifact of an original type, on this computer: the core, answering Node's requests. */
export class FrameSite extends FrameCore implements Site {
  /** The type folder. */
  readonly typeDir: string;

  /** Its sharing on the local network; absent: a page that cannot be shared. */
  readonly share?: FrameSharing;

  /** In a workspace-confined daemon, the workspace: an action writes nowhere else. */
  readonly workspace?: FrameSiteContext['workspace'];

  /** Snapshot visits under way: credential → their viewer. */
  private readonly visits = new Map<string, FrameViewer>();

  constructor(root: string, typeDir: string, declaration: Declaration, env: FrameEnv, sharing: FrameSharing | null = null, workspace?: FrameSiteContext['workspace']) {
    super(root, declaration, env);
    this.typeDir = typeDir;
    if (workspace) this.workspace = workspace;
    if (sharing) this.share = sharing;
  }

  override close(): void {
    this.share?.close();
    super.close();
  }

  // ---- snapshot visits ---------------------------------------------------------------------------------------------

  /**
   * Starts a snapshot visit: a one-time credential (unguessable, this artifact's only) and the address of the inner
   * shell under it, `<shell origin>/snapshot/<credential>/`. Until `end()`, every request under that address is a
   * read-only viewer of its own (the owner's level and name, so the page draws as the person sees it): it reads, each
   * write is refused, it is no peer of anyone, and its event stream says `hello` and nothing more
   * ({@link FrameViewer.snapshot}, as the core treats it). After `end()` the address is not this site's any more (404). The credential is never logged.
   */
  beginSnapshot(): { url: string; end(): void } {
    const credential = randomBytes(24).toString('base64url');
    this.visits.set(credential, { ...localUser(), snapshot: true });
    return { url: `${this.shellOrigin}/snapshot/${credential}/`, end: () => void this.visits.delete(credential) };
  }

  /** Snapshot visits under way. */
  get snapshotVisits(): number {
    return this.visits.size;
  }

  /** A snapshot visit's address, while it lasts (serve() then routes it here: `Site.claims`). */
  claims(pathname: string): boolean {
    const m = SNAPSHOT_PATH.exec(pathname);
    return !!m && this.visits.has(m[1]!);
  }

  // ---- requests on the inner shell's origin (under Site.page) ------------------------------------------------------

  async handle(req: IncomingMessage, res: ServerResponse | StreamResponse): Promise<void> {
    // A snapshot visit: its credential must be live, and the path below it is the inner shell's as usual.
    const visit = SNAPSHOT_PATH.exec(req.url ?? '/');
    if (visit) {
      const snapshot = this.visits.get(visit[1]!);
      // Drawn by this computer's own browser: never a guest's.
      if (!snapshot || (this.share && !this.share.isOwner(req))) {
        req.resume?.();
        res.writeHead(404);
        res.end();
        return;
      }
      req.url = `${visit[2] || '/'}${visit[3] ?? ''}`;
      snapshotRequests.set(req, snapshot);
    }
    const plain = plainRequest(req);
    if (this.share && !visit && !overSocket(res)) {
      const { pathname } = new URL(plain.url || '/', 'http://local');
      const link = SHARE_LINK.exec(pathname);
      if (link) return this.share.link(req, res, link[1]!);
      // Someone it is not (or no longer) shared with: a page that says so, for a browser.
      if (!this.env.admit(plain)) return this.share.denied(req, res, pathname === '/' || pathname === '/index.html');
    }
    if (overSocket(res)) {
      if (this.acceptsStream(plain)) return this.events(req, plain, res);
      res.writeHead(404);
      res.end();
      return;
    }
    if (new URL(plain.url || '/', 'http://local').pathname === FRAME_SAMPLE_ROUTES.call) return this.sample(req, plain, res);
    if (new URL(plain.url || '/', 'http://local').pathname === FRAME_MCP_ROUTES.call) return this.sample(req, plain, res, true);
    if (new URL(plain.url || '/', 'http://local').pathname === FRAME_MEDIA_ROUTES.call) return this.sample(req, plain, res, 'media');
    const reply = await this.request(plain);
    if ('events' in reply) return this.events(req, plain, res);
    sendReply(req, res, reply);
  }

  /**
   * `POST /api/frame/sample`: the call's NDJSON stream, written line by line as the daemon sends it. The inner shell
   * closing its request (the page cancelled, or went away) aborts the daemon's.
   */
  private async sample(req: IncomingMessage, plain: FrameRequest, res: ServerResponse, mcp: boolean | 'media' = false): Promise<void> {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    // `mcp`: a connector call (`POST /api/frame/mcp/call`), streamed the same way.
    // `media`: a media call (`POST /api/frame/media`), streamed the same way.
    const answer: FrameReply | FrameSampleStream =
      mcp === 'media' ? await this.mediaStream(plain, controller.signal) : mcp ? await this.mcpStream(plain, controller.signal) : await this.sampleStream(plain, controller.signal);
    if (!('stream' in answer)) return sendReply(req, res, answer);
    res.writeHead(answer.status, answer.headers);
    res.flushHeaders();
    try {
      for await (const chunk of answer.stream) {
        if (controller.signal.aborted) break;
        res.write(chunk);
      }
    } catch (error) {
      this.log(`sample: ${(error as Error)?.message ?? error}`);
    }
    if (!res.writableEnded && !res.destroyed) res.end();
  }

  /** The event stream of one inner shell: JSON objects, over a `baoyu-sse` WebSocket or as SSE. */
  private events(req: IncomingMessage, plain: FrameRequest, res: ServerResponse | StreamResponse): void {
    const client = String(new URL(plain.url || '/', 'http://local').searchParams.get('c') ?? '');
    if (!FrameCore.validClient(client)) {
      res.writeHead(400);
      res.end();
      return;
    }
    const sse = !overSocket(res);
    if (sse) res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    else res.writeHead(200);
    const send = (obj: FrameEvent): void => {
      try {
        res.write(sse ? `data: ${JSON.stringify(obj)}\n\n` : JSON.stringify(obj));
      } catch {
        // closing
      }
    };
    const closed = this.connect(plain, client, { send, end: () => res.end() });
    const ping = sse ? setInterval(() => res.write(': ping\n\n'), 25_000) : null;
    req.on('close', () => {
      if (ping) clearInterval(ping);
      closed();
    });
  }

  // ---- the page's own origin (Site.content) ------------------------------------------------------------------------

  async content(req: IncomingMessage, res: ServerResponse): Promise<void> {
    sendReply(req, res, await this.contentRequest(plainRequest(req)));
  }

  contentUpgrade(_req: IncomingMessage, socket: Duplex): void {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
  }
}
