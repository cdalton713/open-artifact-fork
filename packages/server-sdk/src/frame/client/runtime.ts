/**
 * Frame Runtime of frame-host. Loaded first in an original page's <head>, on
 * the page's own origin. It defines `window.openArtifacts` (and `window.claude` and the older `window.openArtifact`,
 * the same object): `use(name)` and the granted capabilities. Every call is a `__frame_cap` postMessage to the inner
 * shell (the parent frame, whose origin the server wrote into
 * `window.__OPEN_ARTIFACTS_FRAME`); the shell carries it to the local backend and
 * answers. Nothing here talks to the network by itself.
 *
 * Follows the frame runtime where a page can tell: the call envelope
 * and ids, `{code, message}` errors, per-capability timeouts and what they
 * do, acks (900 s once acked), `__frame_cap_rewired` with brokerGen, lazy
 * `__frame_cap_want` / `__frame_cap_grant`, the `user` config answered
 * locally. Deviations are marked "Here:". `sample` lives in sample.ts, which
 * this script loads on the page's first `use("sample")` or call.
 *
 * Served as one classic script: esbuild bundles it with the few modules it
 * imports, or from source the server joins them (`clientScriptFromSource`).
 */

import type { CommentPlace } from '@openartifactsai/protocol';
import type { FrameComments, FrameAnchorCallbacks, PageAnchorDraft, PageElementAnchor, PagePoint, PageThreadPin, PageCommentListener, PageCommentSend, PageCommentThread, PageAnchorController } from '../page-comments.ts';
import type {
  FrameServices, PageArtifactInfo, PageFileWrite, PagePermissionState, PagePerson,
  PageRoom, PageRoomMessageListener, PageRoomPeer, PageRoomSender, PageSendStatus,
} from '../page-services.ts';
import type { BlobInfo, BlobList, FileEntry, FrameLevel, Json, PublishResult } from '../page-values.ts';
import type {
  FrameCollectionRef, FrameDatabase, FrameDbError, FrameDbValue, FrameDocument, FrameDocumentChange,
  FrameDocRef, FrameDocSnapshot, FrameLease, FrameQuery, FrameQuerySnapshot, FrameSnapshotListener, FrameWhereOp,
} from '../page-db.ts';
import type { FrameBoot, FrameEmbedToShell, Peer } from '../wire.ts';
import type {
  FramePageRuntime, PageArtifacts, PageCapabilities, PageEmbed, PageEmbedState, PageEmbedStatus, PageEmbedView, PageHot, PageHotHandoff,
  PageHotOrigin, PageHotRestart, PageHotUpdate, PageNamespace,
} from '../page-api.ts';
import type { SampleFunction, SampleLimits } from '@openartifactsai/protocol/sample';
import type { SampleHost, SampleModule } from './sample.ts';
import type { McpPageHost, McpPageModule } from './mcp.ts';
import type { RunningApp } from './mcp-app.ts';
import { selectedWords } from './page/selection.ts';
import { areaInWords, boxOfShares, elementOfArea, heldChildren, readShares, sharesOf, SMALLEST_AREA } from './runtime/areas.ts';
import { isSeen, visibleMiddle, wordsOverScene, type Box } from './runtime/boxes.ts';
import { turnToSlideOf } from './runtime/deck.ts';
import { enterOnOwnStops, watchAlt } from './runtime/keys.ts';
import { watchPointer } from './runtime/pointer.ts';
import { findKept, keep, placeAmong, quoteOf, readKept } from './runtime/quotes.ts';
import { isOtherScreen, readScreen, screenNow } from './runtime/screens.ts';
import { markOf, readMark, wordFinder } from './runtime/words.ts';

(() => {
  'use strict';
  const w = window as Window & {
    __OPEN_ARTIFACTS_FRAME?: FrameBoot;
    /** What init said that the page module (client/page.ts) uses: it may start after init came. */
    __openArtifactsShellInit?: Record<string, unknown>;
    openArtifacts?: FramePageRuntime & { __openArtifactsFrame?: boolean };
  };
  function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
  }
  if (w.openArtifacts && w.openArtifacts.__openArtifactsFrame) return;

  const boot: Partial<FrameBoot> = w.__OPEN_ARTIFACTS_FRAME || {};
  const SHELL = boot.shellOrigin || '';
  const parentWin = window.parent;
  const framed = !!SHELL && !!parentWin && parentWin !== window;
  const INIT_TIMEOUT_MS = 10_000;
  /** While the document is still parsing (and nothing waits on a capability), the wait for the shell starts over, up to this far into the page's life. */
  const INIT_PARSING_LIMIT_MS = 35_000;
  const WANT_TIMEOUT_MS = 10_000;
  const ACKED_MS = 900_000;
  const BUDGET_MAX_MS = 600_000;
  const REWIRED_MESSAGE = 'may not have run: the artifact was updated before this call was answered';
  /** The page side of `sample` (client/sample.ts), on this page's origin. */
  const SAMPLE_SRC = '/_runtime/open-artifacts-sample.js';
  const SAMPLE_LOAD_MS = 15_000;
  const MCP_SRC = '/_runtime/open-artifacts-mcp.js';
  const PAGE_SRC = '/_runtime/open-artifacts-page.js';
  const BEHAVIOR_WAIT_MS = 1000;
  const MAX_BEHAVIOR_TRIES = 4;
  /** The protocol's SAMPLE_MAX_QUEUED_BEFORE_START (a plain script: no values imported; a test holds them equal). */
  const SAMPLE_MAX_EARLY = 6;
  const grants: string[] = Array.isArray(boot.grants) ? boot.grants.slice() : [];
  const stubs: string[] = Array.isArray(boot.stubs) ? boot.stubs.slice() : [];

  
  const TIMEOUTS: Record<string, [number, string | null, number]> = {
    downloads: [150_000, 'unavailable', 0],
    assets: [130_000, 'upstream_error', ACKED_MS],
    user: [20_000, null, 0],
    artifact: [130_000, 'upstream_error', 0],
    comments: [130_000, 'upstream_error', ACKED_MS],
    permissions: [130_000, 'upstream_error', ACKED_MS],
    room: [130_000, 'upstream_error', 0],
    db: [130_000, 'unavailable', 0],
    // Only its permission methods go through call(): `request` waits for the person once the shell acks it.
    sample: [130_000, 'upstream_error', ACKED_MS],
    // Only its permission state goes through call(); client/mcp.ts carries the rest.
    mcp: [70_000, 'upstream_error', 0],
    // `resolve`: the inner shell asks frame-host which artifact a link names.
    embed: [20_000, 'upstream_error', 0],
    // A call is acked at once (it may wait for the person, and run ten minutes); its progress keeps it alive.
    media: [130_000, 'upstream_error', ACKED_MS],
    // `info`: frame-host asks the daemon, which asks the artifact's own type.
    artifacts: [20_000, 'upstream_error', 0],
  };

  const PREFIX: Record<string, string> = { media: 'g', mcp: 'c', sample: 'a', downloads: 'd', assets: 'e', permissions: 'p', user: 'u', artifact: 's', room: 'r', comments: 'k', db: 'b', embed: 'm', artifacts: 'o' };
  /** Calls sent with the user's activation. */
  const ACTIVATED: Record<string, true> = { 'permissions.request': true, 'sample.request': true, 'sample.manage': true, 'room.sendToAgentSession': true, 'artifacts.open': true };

  interface Pending {
    cap: string;
    method: string;
    resolve(v: unknown): void;
    reject(e: unknown): void;
    timer: ReturnType<typeof setTimeout> | null;
    /** The shell acked it: its progress keeps the long deadline. */
    acked?: boolean;
    /** What the call's progress (`__frame_cap_p` with `p`) is handed to. */
    onProgress?: (progress: unknown) => void;
  }

  let seq = 0;
  const salt = new Uint32Array(1);
  const pending = new Map<string, Pending>();
  interface PageSession {
    client?: string;
    grants: Set<string>;
    capBudgets: Record<string, unknown>;
    usable: string[];
    capWants: boolean;
  }
  let init: PageSession | null = null;
  let initDone = false;
  let initWaiters: ((v: PageSession | null) => void)[] = [];
  /** The broker generation this page knows (from init, a grant or a rewire). */
  let brokerGen: number | undefined;
  const configs: Record<string, Record<string, unknown>> = Object.create(null);

  function post(msg: unknown, activation = false): void {
    if (!framed) return;
    try {
      // includeUserActivation: Chromium's, ignored elsewhere.
      if (activation) parentWin.postMessage(msg, { targetOrigin: SHELL, includeUserActivation: true } as WindowPostMessageOptions);
      else parentWin.postMessage(msg, SHELL);
    } catch {
      // the shell went away
    }
  }

  function frameError(code: unknown, message: unknown, extra?: unknown, name?: string): Error & { code: string } {
    const err = Object.assign(new Error(typeof message === 'string' && message ? message : String(code || 'error')), {
      name: name || 'FrameError',
      code: typeof code === 'string' && code ? code : 'upstream_error',
    });
    if (isRecord(extra)) for (const k of Object.keys(extra)) {
      if (k !== 'message' && k !== 'name' && k !== 'stack' && k !== 'code') Reflect.set(err, k, extra[k]);
    }
    return err;
  }

  function whenInit(): Promise<PageSession | null> {
    if (initDone) return Promise.resolve(init);
    return new Promise((resolve) => initWaiters.push(resolve));
  }

  function finishInit(packet: Record<string, unknown> | null): void {
    if (initDone) return;
    initDone = true;
    if (packet) {
      if (typeof packet.brokerGen === 'number') brokerGen = packet.brokerGen;
      const { hostKeys, hostVisible, hostShown, inFront, asked } = packet;
      w.__openArtifactsShellInit = { hostKeys, hostVisible, hostShown, inFront, asked };
      const grants = new Set<string>();
      if (isRecord(packet.capabilities)) {
        for (const [name, grant] of Object.entries(packet.capabilities)) {
          if (!grant) continue;
          grants.add(name);
          configs[name] = isRecord(grant) && isRecord(grant.config) ? grant.config : {};
        }
      }
      init = {
        client: typeof packet.client === 'string' ? packet.client : undefined, grants,
        usable: Array.isArray(packet.usable) ? packet.usable.filter((name: unknown): name is string => typeof name === 'string') : [],
        capBudgets: isRecord(packet.capBudgets) ? packet.capBudgets : {}, capWants: packet.capWants === true,
      };
      shimDevices();
      // Another page shows this one in an embed: its input, and the height reporting, start now.
      if (isRecord(packet.embed) && packet.embed.embedded === true) startEmbedded(packet.embed.input, packet.embed.host);
      else if (packet.measureCard === true) {
        measureCard = true;
        followHeight();
      }
    }
    const list = initWaiters;
    initWaiters = [];
    for (const fn of list) fn(init);
  }

  function timeoutOf(cap: string, method: string): [number, string | null] {
    const t = TIMEOUTS[cap] || [130_000, 'upstream_error', 0];
    const methods = init?.capBudgets[cap];
    const budget = isRecord(methods) ? methods[method] : undefined;
    if (typeof budget === 'number' && budget > 0) return [Math.min(budget, BUDGET_MAX_MS) + 2000, t[1]];
    return [t[0], t[1]];
  }

  function arm(id: string, p: Pending, ms: number, code: string | null): void {
    if (p.timer) clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      if (!pending.delete(id)) return;
      if (code === null) p.resolve(null);
      else p.reject({ code, message: `${p.cap}.${p.method} did not answer in time.` });
    }, ms);
  }

  function call<Result = unknown>(
    cap: string,
    method: string,
    arg: unknown,
    errorName?: string,
    transfer?: Transferable[],
    hooks?: { onProgress?: (progress: unknown) => void; onId?: (id: string) => void },
  ): Promise<Result> {
    if (!framed) return Promise.reject(frameError('unavailable', 'This page is not inside its frame shell.', null, errorName));
    return new Promise((resolve, reject) => {
      crypto.getRandomValues(salt);
      const id = `${PREFIX[cap] || 'x'}${salt[0]!.toString(36)}.${++seq}`;
      hooks?.onId?.(id);
      const p: Pending = {
        cap,
        method,
        resolve: (v) => {
          if (p.timer) clearTimeout(p.timer);
          resolve(v as Result);
        },
        reject: (reason: unknown) => {
          const e = isRecord(reason) ? reason : undefined;
          if (p.timer) clearTimeout(p.timer);
          if (boot.debug) post({ __open_artifacts_console: true, level: 'warn', text: `${cap}.${method} → ${(e && e.code) || 'error'}: ${(e && e.message) || ''}` });
          reject(frameError(e && e.code, e && e.message, e, errorName));
        },
        timer: null,
        ...(hooks?.onProgress ? { onProgress: hooks.onProgress } : {}),
      };
      pending.set(id, p);
      const [ms, code] = timeoutOf(cap, method);
      arm(id, p, ms, code);
      const msg: Record<string, unknown> = { __frame_cap: true, cap, id, method, args: [arg] };
      if (brokerGen !== undefined) msg.brokerGen = brokerGen;
      if (cap === 'assets') msg.holds = true;
      const activation = cap === 'comments' || ACTIVATED[`${cap}.${method}`] === true;
      try {
        const options: WindowPostMessageOptions & { includeUserActivation?: boolean } = { targetOrigin: SHELL };
        if (transfer && transfer.length) options.transfer = transfer;
        if (activation) options.includeUserActivation = true;
        parentWin.postMessage(msg, options);
      } catch (e) {
        pending.delete(id);
        p.reject({ code: 'invalid_argument', message: String((e as Error)?.message || e) });
      }
    });
  }

  // ---- messages from the shell ------------------------------------------------------------------------------------

  const dbSubs = new Map<string, { deliver(d: Record<string, unknown>): void; resubscribe(): void; revoke(): void }>();
  const roomHandlers = new Map<string, Set<PageRoomMessageListener>>();
  const peerHandlers = new Set<(peers: PageRoomPeer[]) => void>();
  const connHandlers = new Set<(connected: boolean) => void>();
  const wants = new Map<string, (grant: Record<string, unknown>) => void>();
  const sampleRoutes = new Map<string, (message: Record<string, unknown>) => void>();
  let anchorSerial = 0;
  let anchors: { callbacks: FrameAnchorCallbacks; registration: number; draftIds: Set<string> } | null = null;
  let commentsMode = false;
  /** This person can comment here. */
  let commentsOffered = false;

  window.addEventListener('message', (ev: MessageEvent<unknown>) => {
    if (ev.source !== parentWin || ev.origin !== SHELL) return;
    const d = ev.data;
    if (!isRecord(d)) return;
    if (isRecord(d.__frame_init)) return finishInit(d.__frame_init);
    // A `sample` call's (or its limits'): answers, acks and progress go to sample.ts.
    const sampleRoute = typeof d.id === 'string' ? sampleRoutes.get(d.id) : undefined;
    if (sampleRoute && (d.__frame_cap_r === true || d.__frame_cap_ack === true || d.__frame_cap_p === true)) return sampleRoute(d);
    // A connector watch's answer (the inner shell polls it): client/mcp.ts hands it to the page's handler.
    if (d.__frame_mcp_watch === true) return void mcpModule?.watchEvent(d);
    if (d.__frame_cap_p === true) {
      // Progress of any other call: it is alive, its timer starts again.
      const p = typeof d.id === 'string' ? pending.get(d.id) : undefined;
      if (!p || typeof d.id !== 'string') return;
      const t = TIMEOUTS[p.cap];
      // An acked media call keeps its long deadline: a source may report seldom.
      if (p.acked && p.cap === 'media' && t && t[2]) arm(d.id, p, t[2], t[1]);
      else arm(d.id, p, ...timeoutOf(p.cap, p.method));
      if (p.onProgress && d.p !== undefined) {
        try {
          p.onProgress(d.p);
        } catch (e) {
          setTimeout(() => {
            throw e;
          });
        }
      }
      return;
    }
    if (d.__frame_cap_r === true) {
      if (typeof d.id !== 'string') return;
      const p = pending.get(d.id);
      if (!p) return;
      pending.delete(d.id);
      if (d.error != null) p.reject(d.error);
      else p.resolve(d.result);
      return;
    }
    if (d.__frame_cap_ack === true) {
      if (typeof d.id !== 'string') return;
      const p = pending.get(d.id);
      const t = p && TIMEOUTS[p.cap];
      if (p && t && t[2]) {
        p.acked = true;
        arm(d.id, p, t[2], t[1]);
      }
      return;
    }
    if (d.__frame_cap_rewired === true) return onRewired(d);
    if (d.__frame_cap_grant === true) {
      if (typeof d.cap !== 'string') return;
      const fn = wants.get(d.cap === 'self' ? 'artifact' : d.cap);
      if (fn) fn(d);
      return;
    }
    if (d.__frame_db_ev === true) {
      if (typeof d.sub !== 'string') return;
      const sub = dbSubs.get(d.sub);
      if (sub) sub.deliver(d);
      return;
    }
    if (d.__frame_room_ev === true) return onRoomEvent(d);
    if (d.__frame_embed_input === true) return onEmbedInput(d.input);
    if (d.__frame_embed_event === true) return onOverlayEvent(d);
    if (d.__frame_hot_capture === true) return onHotCapture(d);
    if (d.__frame_hot_update === true) return onHotUpdate(d);
    if (d.__open_artifacts_comments === true) onCommentsEvent(d);
    if (d.__frame_comments === true) commentsOffered = d.available === true;
  });

  
  function onRewired(d: Record<string, unknown>): void {
    const changed = typeof d.brokerGen === 'number' && brokerGen !== undefined && d.brokerGen !== brokerGen;
    if (typeof d.brokerGen === 'number') brokerGen = d.brokerGen;
    const caps: string[] | null = Array.isArray(d.caps) && d.caps.every((c: unknown) => typeof c === 'string') ? d.caps : null;
    const gone = (cap: string): boolean => !!caps && caps.indexOf(cap) < 0 && !(cap === 'artifact' && caps.indexOf('self') >= 0);
    for (const [id, p] of [...pending]) {
      if (gone(p.cap) && p.cap === 'db') {
        pending.delete(id);
        p.reject({ code: 'revoked', message: 'The document store is no longer available to this artifact.' });
      } else if (changed && !(p.cap === 'artifact' && p.method === 'publish')) {
        // A publish is answered either way (written, or refused for its stale stamp); publish(html) rewires every view
        // itself, before its own answer arrives.
        pending.delete(id);
        if (p.cap === 'user') p.resolve(null);
        else p.reject({ code: p.cap === 'db' || p.cap === 'downloads' ? 'unavailable' : 'upstream_error', message: REWIRED_MESSAGE });
      }
    }
    // A listener may subscribe again from its error callback. Only retire the watches in this update.
    if (gone('db')) for (const s of [...dbSubs.values()]) s.revoke();
    else if (changed) for (const s of dbSubs.values()) s.resubscribe();
    if (gone('room')) {
      connected = false;
      for (const fn of connHandlers) safely(fn, false);
    }
    if (changed || gone('sample')) sampleModule?.rewired(REWIRED_MESSAGE);
    if (changed || gone('mcp')) mcpModule?.rewired(REWIRED_MESSAGE, gone('mcp'));
  }

  function connect(): void {
    if (!framed) return finishInit(null);
    let tries = 0;
    // Here: `__frame_connect` repeats every 400 ms.
    const tick = (): void => {
      if (initDone) return;
      post({ __frame_connect: true, contract: boot.contract, key: boot.key });
      if (document.readyState === 'loading' && !initWaiters.length && performance.now() < INIT_PARSING_LIMIT_MS) tries = 0;
      if (++tries * 400 < INIT_TIMEOUT_MS) setTimeout(tick, 400);
      else finishInit(null);
    };
    tick();
  }

  function safely<Args extends unknown[]>(fn: (...args: Args) => unknown, ...args: Args): void {
    try {
      fn(...args);
    } catch (e) {
      setTimeout(() => {
        throw e;
      });
    }
  }

  // ---- db -----------------------------------------------------------------------------------------------------------
  // Here: the db wire is this host's own (one object argument; subscriptions re-run by the shell, delivered as
  

  const SEG = /^[A-Za-z0-9_\-.~:@+]+$/;
  const enc = new TextEncoder();
  function segsOf(path: unknown, kind: 'doc' | 'collection'): string[] {
    if (typeof path !== 'string') throw new TypeError('A db path is a string.');
    const t = path;
    if (!t) throw new TypeError('An empty db path.');
    if (enc.encode(t).length > 1000) throw new TypeError('A db path is at most 1000 bytes.');
    const segs = t.split('/');
    if (segs.length > 16) throw new TypeError('A db path has at most 16 segments.');
    for (const s of segs) {
      if (!SEG.test(s) || s === '.' || s === '..' || enc.encode(s).length > 200) throw new TypeError(`Bad db path segment ${JSON.stringify(s)}.`);
    }
    if (kind === 'doc' && segs.length % 2 !== 0) throw new TypeError(`${t} names a collection, not a document.`);
    if (kind === 'collection' && segs.length % 2 !== 1) throw new TypeError(`${t} names a document, not a collection.`);
    return segs;
  }
  const clone = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;

  function fieldOf(data: FrameDocument | undefined, field: string): FrameDbValue | undefined {
    let value: FrameDbValue | undefined = data;
    for (const key of String(field).split('.')) {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
      value = (value as FrameDocument)[key];
    }
    return value;
  }

  const META = Object.freeze({ fromCache: false, hasPendingWrites: false });

  function freezeData<T extends FrameDbValue | undefined>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      for (const child of Object.values<FrameDbValue>(value)) freezeData(child);
      Object.freeze(value);
    }
    return value;
  }

  function sameData(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (Array.isArray(left) || Array.isArray(right)) {
      return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item: unknown, i) => sameData(item, right[i]));
    }
    if (!isRecord(left) || !isRecord(right)) return false;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameData(left[key], right[key]));
  }

  function docSnap(ref: FrameDocRef, data: FrameDocument | undefined): FrameDocSnapshot {
    const value = freezeData(data);
    return Object.freeze({
      id: ref.id, ref, exists: data !== undefined, metadata: META,
      data: () => value,
      get: (field: string) => fieldOf(value, field),
    });
  }

  type DbRow = { id: string; data: FrameDocument };
  type DbRead = { exists: false } | { exists: true; data: FrameDocument };
  interface DbReply {
    get: DbRead;
    query: { docs: DbRow[] };
    add: { path: string };
    acquire: FrameLease;
    release: { released: boolean };
    set: unknown; update: unknown; delete: unknown; subscribe: unknown; unsubscribe: unknown;
  }
  const dbCall = <M extends keyof DbReply>(method: M, arg: unknown): Promise<DbReply[M]> =>
    call<DbReply[M]>('db', method, arg, 'DbError');

  /** The name of a value whose content JSON would drop without a word (a Map, bytes, a File), else ''. */
  function droppedByJson(value: unknown): string {
    if (typeof value !== 'object' || value === null) return '';
    const kind = Object.prototype.toString.call(value).slice(8, -1);
    if (/^(Object|Array|String|Number|Boolean)$/.test(kind)) return '';
    return ArrayBuffer.isView(value) || Object.keys(value).length === 0 ? kind : '';
  }
  /** A call that carries a document's data: what JSON cannot carry is refused here, before anything leaves. */
  function dbSave<M extends 'set' | 'update' | 'add' | 'acquire'>(method: M, data: FrameDocument | undefined, arg: (json: FrameDocument | undefined) => unknown): Promise<DbReply[M]> {
    let lost = '';
    try {
      const text = JSON.stringify(data, (_field, value: unknown) => {
        lost ||= droppedByJson(value);
        return value;
      });
      if (!lost) return dbCall(method, arg(data === undefined ? data : JSON.parse(text) as FrameDocument));
    } catch (error) {
      lost = error instanceof Error ? error.message : String(error);
    }
    return Promise.reject(frameError('invalid_argument', `Document data must be plain JSON data (${lost}).`, null, 'DbError'));
  }

  function observer<T>(next: FrameSnapshotListener<T>, error?: (reason: FrameDbError) => void) {
    const handler = typeof next === 'function' ? next : next?.next?.bind(next);
    if (typeof handler !== 'function') throw new TypeError('onSnapshot needs a callback.');
    const onError = typeof next === 'object' ? next?.error?.bind(next) : error;
    return { next: handler, error: onError ?? ((reason: FrameDbError) => { throw reason; }) };
  }

  interface PageQuery {
    where?: { field: string; op: FrameWhereOp; value: FrameDbValue }[];
    orderBy?: { field: string; dir: 'asc' | 'desc' };
    limit?: number;
  }

  function subscribe(kind: 'doc' | 'query', path: string, spec: PageQuery | null, onData: (event: Record<string, unknown>) => void, onError: (reason: FrameDbError) => void): () => void {
    const id = `sub${++seq}`;
    let active = true;
    let generation = 0;
    const stop = (): void => {
      if (!active) return;
      active = false;
      if (dbSubs.delete(id)) dbCall('unsubscribe', { sub: id }).catch(() => {});
    };
    const fail = (error: FrameDbError): void => {
      if (!active) return;
      stop();
      safely(onError, error);
    };
    if (dbSubs.size >= 64) {
      queueMicrotask(() => fail(frameError('resource_exhausted', 'At most 64 db subscriptions.', null, 'DbError')));
      return stop;
    }
    const start = (): void => {
      const current = ++generation;
      dbCall('subscribe', { sub: id, kind, path, spec }).catch((error) => {
        if (current === generation) fail(error);
      });
    };
    dbSubs.set(id, {
      deliver: (event: Record<string, unknown>) => {
        if (event.error) {
          const reason = isRecord(event.error) ? event.error : {};
          fail(frameError(reason.code, reason.message, null, 'DbError'));
        } else onData(event);
      },
      resubscribe: start,
      revoke: () => fail(frameError('revoked', 'The document store is no longer available to this artifact.', null, 'DbError')),
    });
    start();
    return stop;
  }

  let holder: string | null = null;
  const holderId = (): string => (holder ||= `tab-${Math.random().toString(36).slice(2, 10)}`);

  function docRef(path: string): FrameDocRef {
    const segs = segsOf(path, 'doc');
    const full = segs.join('/');
    const ref: FrameDocRef = {
      id: segs[segs.length - 1],
      path: full,
      get parent() {
        return collectionRef(segs.slice(0, -1).join('/'));
      },
      collection: (sub: string) => collectionRef(`${full}/${sub}`),
      get: () => dbCall('get', { path: full }).then((r) => docSnap(ref, r && r.exists ? r.data : undefined)),
      set: (data, options) => dbSave('set', data, (json) => ({ path: full, data: json, ...(options?.merge === true ? { merge: true } : {}) })).then(() => {}),
      update: (data) => dbSave('update', data, (json) => ({ path: full, data: json })).then(() => {}),
      delete: () => dbCall('delete', { path: full }).then(() => {}),
      acquire: (opts) => {
        const o = opts || {};
        return dbSave('acquire', o.data, (data) => ({ path: full, options: { holder: o.holder || holderId(), ttlMs: o.ttlMs === undefined ? 30000 : o.ttlMs, data } }));
      },
      release: (h?: string) => dbCall('release', { path: full, holder: h || holderId() }),
      onSnapshot: (next, error) => {
        const o = observer(next, error);
        let previous: ReturnType<typeof docSnap> | undefined;
        return subscribe('doc', full, null, (d) => {
          const data = d.exists && isDocumentData(d.data) ? d.data : undefined;
          if (!previous || !sameData(previous.data(), data)) {
            previous = docSnap(ref, data);
            o.next(previous);
          }
        }, o.error);
      },
    };
    return ref;
  }

  // The store validates document contents before the shell sends these records.
  function isDocumentData(value: unknown): value is FrameDocument {
    return isRecord(value) && !Array.isArray(value);
  }
  function isDbRow(value: unknown): value is DbRow {
    return isRecord(value) && typeof value.id === 'string' && isDocumentData(value.data);
  }

  function querySnapshot(path: string, rows: readonly DbRow[], previous: readonly FrameDocSnapshot[] | null): FrameQuerySnapshot {
    const old = new Map(previous?.map((doc) => [doc.id, doc]));
    const next = Object.freeze(rows.map(({ id, data }) => {
      const doc = old.get(id);
      return doc && sameData(data, doc.data()) ? doc : docSnap(docRef(`${path}/${id}`), data);
    }));
    const retained = new Set(next.map((doc) => doc.id));
    const order = previous?.map((doc) => doc.id) ?? [];
    const changes: FrameDocumentChange[] = [];
    for (let i = order.length - 1; i >= 0; i--) {
      const id = order[i]!;
      if (retained.has(id)) continue;
      changes.push(Object.freeze({ type: 'removed', doc: old.get(id)!, oldIndex: i, newIndex: -1 }));
      order.splice(i, 1);
    }
    // Each index addresses the list after the preceding changes have been applied.
    next.forEach((doc, newIndex) => {
      const oldIndex = order[newIndex] === doc.id ? newIndex : order.indexOf(doc.id, newIndex);
      if (oldIndex === newIndex && old.get(doc.id) === doc) return;
      if (oldIndex >= 0) order.splice(oldIndex, 1);
      order.splice(newIndex, 0, doc.id);
      changes.push(Object.freeze({ type: oldIndex === -1 ? 'added' : 'modified', doc, oldIndex, newIndex }));
    });
    const frozenChanges = Object.freeze(changes);
    return Object.freeze<FrameQuerySnapshot>({
      docs: next, size: next.length, empty: next.length === 0, metadata: META,
      forEach: (fn, thisArg) => next.forEach(fn, thisArg),
      docChanges: () => frozenChanges,
    });
  }

  const OPS = ['==', '!=', '<', '<=', '>', '>=', 'in', 'not-in', 'array-contains'];
  function query(path: string, spec: PageQuery): FrameQuery {
    return {
      where: (field, op, value) => {
        if (OPS.indexOf(op) < 0) throw new TypeError(`where(): unknown operator ${op}`);
        return query(path, { ...spec, where: (spec.where || []).concat([{ field: String(field), op, value: clone(value) }]) });
      },
      orderBy: (field: string, dir?: string) => {
        if (spec.orderBy) throw new TypeError('One orderBy() per query.');
        return query(path, { ...spec, orderBy: { field: String(field), dir: dir === 'desc' ? 'desc' : 'asc' } });
      },
      limit: (n: number) => {
        if (!Number.isInteger(n) || n < 1 || n > 1000) throw new TypeError('limit() takes 1 to 1000.');
        return query(path, { ...spec, limit: n });
      },
      get: () => dbCall('query', { path, spec }).then((r) => querySnapshot(path, (r && r.docs) || [], null)),
      onSnapshot: (next, error) => {
        const o = observer(next, error);
        let prev: readonly FrameDocSnapshot[] | null = null;
        return subscribe(
          'query',
          path,
          spec,
          (d) => {
            const docs = d.docs || [];
            if (!Array.isArray(docs) || !docs.every(isDbRow)) return;
            const snap = querySnapshot(path, docs, prev);
            const first = prev === null;
            prev = snap.docs;
            if (first || snap.docChanges().length) o.next(snap);
          },
          o.error,
        );
      },
    };
  }

  function collectionRef(path: string): FrameCollectionRef {
    const segs = segsOf(path, 'collection');
    const full = segs.join('/');
    const collection = Object.assign(query(full, {}), { id: segs[segs.length - 1]!, path: full });
    const withParent = Object.defineProperty(
      collection, 'parent', { get: () => (segs.length > 1 ? docRef(segs.slice(0, -1).join('/')) : null) },
    ) as typeof collection & Pick<FrameCollectionRef, 'parent'>;
    return Object.assign(withParent, {
      doc(id?: string) {
        const key = id === undefined ? Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) => (byte % 36).toString(36)).join('') : id;
        if (typeof key !== 'string' || !SEG.test(key)) throw new TypeError('A document id must be one path segment.');
        return docRef(`${full}/${key}`);
      },
      add: (data: FrameDocument) => dbSave('add', data, (json) => ({ path: full, data: json })).then((r) => docRef(r.path)),
    });
  }

  const network = {
    async origins(): Promise<string[]> {
      await whenInit();
      const origins = configs.network?.origins;
      return Array.isArray(origins) && origins.every((value) => typeof value === 'string') ? [...origins] : [];
    },
  };

  const db: FrameDatabase = {
    collection: (path: string) => collectionRef(path),
    doc: (path: string) => docRef(path),
  };

  // ---- artifact (self) ----------------------------------------------------------------------------------------------

  function bytesToB64(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
    return btoa(out);
  }

  async function encodeContent(value: unknown): Promise<Record<string, unknown>> {
    if (typeof value === 'string') return { text: value };
    if (value instanceof Blob) return { b64: bytesToB64(new Uint8Array(await value.arrayBuffer())), ...(value.type ? { contentType: value.type } : {}) };
    if (value instanceof ArrayBuffer) return { b64: bytesToB64(new Uint8Array(value)) };
    if (ArrayBuffer.isView(value)) return { b64: bytesToB64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
    throw frameError('invalid_content', 'A file is a string, Blob or bytes.');
  }

  const isBytes = (v: unknown): v is Blob | ArrayBuffer | ArrayBufferView => v instanceof Blob || v instanceof ArrayBuffer || ArrayBuffer.isView(v);

  async function publish(files: string | Record<string, PageFileWrite>, opts?: { ifMatch?: Record<string, string | null> }): Promise<PublishResult> {
    // A whole document: in page mode it replaces the artifact's index.html while the files are still this view's
    // version (else conflict), and every view reloads. Here: for any other type index.html is the type's, and the
    // server answers read_only_path.
    if (typeof files === 'string') return call<PublishResult>('artifact', 'publish', { html: files, ver: pageVer });
    if (!files || typeof files !== 'object') throw frameError('invalid_content', 'publish() takes a map of files.');
    const guards = opts && opts.ifMatch && typeof opts.ifMatch === 'object' ? opts.ifMatch : null;
    const paths = Object.keys(files);
    if (paths.length < 1 || paths.length > 256) throw frameError('too_large', 'publish() takes 1 to 256 paths.');
    const out: Record<string, unknown> = {};
    for (const p of paths) {
      const v = files[p];
      const guard = guards && Object.prototype.hasOwnProperty.call(guards, p) ? { ifMatch: guards[p] } : {};
      if (v === null) out[p] = { delete: true, ...guard };
      else if (v && typeof v === 'object' && !isBytes(v)) {
        const g = 'ifMatch' in v ? { ifMatch: v.ifMatch } : guard;
        if ('delete' in v && v.delete === true) out[p] = { delete: true, ...g };
        else out[p] = { ...(await encodeContent('content' in v ? v.content : undefined)), ...('contentType' in v && v.contentType ? { contentType: v.contentType } : {}), ...g };
      } else out[p] = { ...(await encodeContent(v)), ...guard };
    }
    const result = await call<PublishResult>('artifact', 'publish', { files: out });
    // This view's own write keeps it running: the files' version is now the one it has, so a later publish(html)
    // compares with it, not with the version the view was loaded at.
    if (result && typeof result.version === 'string' && result.version) pageVer = result.version;
    return result;
  }

  const self: FrameServices['artifact'] = {
    get id() {
      const id = configs.artifact?.id;
      // The host puts the id in the boot object before exposing the page API.
      return typeof id === 'string' && id ? id : boot.id!;
    },
    publish,
    sync: () => call<{ version: string; files: Record<string, FileEntry> }>('artifact', 'sync', {}),
    metadata: refs => call<Record<string, PageArtifactInfo>>('artifact', 'metadata', { refs: Array.isArray(refs) ? refs : [refs] }),
    search: (q, o) => call<{ results: PageArtifactInfo[] }>('artifact', 'search', { q: String(q || ''), ...(o || {}) }),
    edit: () => Promise.reject(frameError('capability_disabled', 'edit() is for live documents; publish the files instead.')),
  };

  // ---- assets, downloads, permissions --------------------------------------------------------------------------------

  const assets: FrameServices['assets'] = {
    upload: (blob, opts) => {
      if (!(blob instanceof Blob)) return Promise.reject(frameError('invalid_request', 'upload() takes a Blob.'));
      return call<BlobInfo>('assets', 'upload', { blob, type: (opts && opts.type) || blob.type || '' });
    },
    list: () => call<BlobList>('assets', 'list', {}),
    delete: ref => call<{ deleted: boolean }>('assets', 'delete', { ref: typeof ref === 'object' && ref ? ref.id || ref.url : ref }),
  };

  
  // shell, which asks before saving.
  const downloads: FrameServices['downloads'] = {
    save: async opts => {
      const o: Partial<typeof opts> = opts || {};
      const filename = String(o.filename || 'download').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 200) || 'download';
      const data = o.data;
      const blob: Blob = data instanceof Blob ? data : new Blob([typeof data === 'string' || data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? (data as BlobPart) : JSON.stringify(data)]);
      // The bytes stay in this browser. Confirm access just before making the download link.
      if ((await call<boolean>('downloads', 'check', {})) !== true) throw frameError('unavailable', 'Could not confirm export permission. Try again.');
      try {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.rel = 'noopener';
        a.style.display = 'none';
        (document.body || document.documentElement).appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        if (typeof o.request === 'string') post({ __open_artifacts_export_done: true, request: o.request });
        return Promise.resolve({ status: 'saved' });
      } catch (e) {
        return Promise.reject(frameError('unavailable', String((e as Error)?.message || e)));
      }
    },
  };

  // Here: answered in the page; the person on this computer holds every capability the type declared. `sample` is the
  // exception: the person allows a page's model calls themselves, so its shell is asked (never with a dialog for state).
  const samplePermission = (method: 'state' | 'request'): Promise<PagePermissionState> =>
    call<unknown>('sample', method, {}).then(
      (state) => (state === 'granted' || state === 'denied' || state === 'prompt' ? state : 'prompt'),
      () => 'unavailable' as const,
    );
  function permissionState(name: string): Promise<PagePermissionState> {
    if (isDevice(name)) return noDevices() ? Promise.resolve('unavailable') : call<PagePermissionState>('permissions', 'state', { device: name }).catch(() => 'unavailable' as const);
    if (name === 'sample' && grants.indexOf('sample') >= 0) return samplePermission('state');
    // `mcp:<server>`: whether the person allowed the page that connector (read, never asked).
    if (name.startsWith('mcp:') && grants.indexOf('mcp') >= 0) return mcpPermission(name.slice(4));
    if (grants.indexOf(name === 'self' ? 'artifact' : name) >= 0) return Promise.resolve('granted');
    const perms = navigator.permissions;
    if (perms && typeof perms.query === 'function') {
      return perms.query({ name } as PermissionDescriptor).then(
        (s) => s.state,
        () => 'unavailable',
      );
    }
    return Promise.resolve('unavailable');
  }
  async function permissionMap(list: readonly string[], request = false): Promise<Record<string, PagePermissionState>> {
    const out: Record<string, PagePermissionState> = {};
    await Promise.all(list.map(async (n) => (out[String(n)] = request && String(n) === 'sample' && grants.indexOf('sample') >= 0 ? await samplePermission('request') : await permissionState(String(n)))));
    return out;
  }
  function stateOfPermissions(): Promise<Record<string, PagePermissionState>>;
  function stateOfPermissions(name: string): Promise<PagePermissionState>;
  function stateOfPermissions(name?: string): Promise<PagePermissionState | Record<string, PagePermissionState>>;
  function stateOfPermissions(name?: string) {
    if (name !== undefined) return permissionState(String(name));
    const devices = noDevices() ? Promise.resolve({}) : call<Record<string, PagePermissionState>>('permissions', 'state', { devices: true }).catch(() => ({}));
    return Promise.all([permissionMap(grants), devices]).then(([rest, device]) => ({ ...rest, ...device }));
  }
  const permissions: FrameServices['permissions'] = {
    state: stateOfPermissions,
    // Of what is not a device, `sample` only when named: a bare request() asks the person about no model.
    request: names => {
      const list = names === undefined ? null : (Array.isArray(names) ? names : [names]).map(String);
      const devices = list && list.filter(isDevice);
      // Posted before anything is awaited, so a click behind the call goes with it.
      const asked = devices && !devices.length ? Promise.resolve({}) : requestDevices(devices);
      const rest = list ? permissionMap(list.filter(name => !isDevice(name)), true) : permissionMap(grants);
      return Promise.all([rest, asked]).then(([others, device]) => ({ ...others, ...device }));
    },
    // The Permissions panel, for a page that declares a device to decide about; else the AI models panel, for one that
    // declares `sample`. Nothing else to manage here.
    manage: async () => {
      await whenInit();
      if (declaredDevices()?.declared.some(name => name !== 'screenshare')) return call<unknown>('permissions', 'manage', {}).then(() => undefined);
      return grants.indexOf('sample') >= 0 ? call<unknown>('sample', 'manage', {}).then(() => undefined, () => undefined) : undefined;
    },
  };

  // ---- devices: camera, microphone, location, … ---------------------------------------------------------------------
  // The page's frame has a declared device only once the person allowed it, which takes a new frame. Until then the
  // browser's own call would only be refused, so it asks the person first and then fails; the shell loads the page again.

  function isDevice(name: string): boolean {
    return /^(camera|microphone|speech|geolocation|motion|screenshare|midi)$/.test(name);
  }
  /** No device is declared, or none can be given here: answered without asking the shell. */
  function noDevices(): boolean {
    return !framed || (initDone && !declaredDevices());
  }
  /** Asks the shell about these devices (null: every declared one); answers a state per device. */
  function requestDevices(devices: string[] | null): Promise<Record<string, PagePermissionState>> {
    if (noDevices()) return Promise.resolve(Object.fromEntries((devices ?? []).map(name => [name, 'unavailable' as const])));
    return call<Record<string, PagePermissionState>>('permissions', 'request', { devices });
  }
  /** The devices the page declares and this view can give it, and those its frame has; null when there are none. */
  function declaredDevices(): { declared: string[]; delegated: string[] } | null {
    const devices = configs.permissions?.devices;
    if (!isRecord(devices) || !Array.isArray(devices.declared) || !Array.isArray(devices.delegated)) return null;
    return { declared: devices.declared as string[], delegated: devices.delegated as string[] };
  }

  /*
   * A device the frame lacks would only be refused by the browser. So each of the browser's own ways into it is replaced:
   * it asks the person, then answers the way that call says no. What they allow comes with the next frame.
   */
  type BrowserCall = (this: unknown, ...args: never[]) => unknown;

  function shimDevices(): void {
    const devices = declaredDevices();
    if (!devices) return;
    const lacks = (name: string): boolean => devices.declared.includes(name) && !devices.delegated.includes(name);
    if (lacks('camera') || lacks('microphone')) hookUserMedia(lacks);
    if (lacks('geolocation')) hookLocation();
    if (lacks('midi')) override(navigator, 'requestMIDIAccess', () => askFirst(['midi']));
    if (lacks('speech')) hookSpeech();
    if (lacks('motion')) hookMotion();
  }

  /** Replaces a method, where this browser has it. */
  function override(owner: unknown, name: string, replacement: BrowserCall): void {
    if (!owner || typeof (owner as Record<string, unknown>)[name] !== 'function') return;
    Object.defineProperty(owner, name, { value: replacement, configurable: true, writable: true });
  }

  /** Asks, and never succeeds: after a yes it leaves the shell ten seconds to load the next frame before failing. */
  function askFirst(names: string[]): Promise<never> {
    return requestDevices(names)
      .then(states => names.every(name => states[name] === 'granted'), () => false)
      .then(allowed => new Promise<never>((_, reject) => {
        const refusal = new DOMException('The viewer has not allowed this artifact to use this device.', 'NotAllowedError');
        if (allowed) setTimeout(() => reject(refusal), 10_000);
        else reject(refusal);
      }));
  }

  function hookUserMedia(lacks: (name: string) => boolean): void {
    const media = navigator.mediaDevices as MediaDevices | undefined;
    const open = media?.getUserMedia?.bind(media);
    override(media, 'getUserMedia', (wanted?: MediaStreamConstraints) => {
      const asked = [wanted?.video ? 'camera' : '', wanted?.audio ? 'microphone' : ''].filter(lacks);
      return asked.length ? askFirst(asked) : open!(wanted);
    });
  }

  function hookLocation(): void {
    let watches = 0;
    const locate = (_found: unknown, failed?: PositionErrorCallback | null): void => {
      // The browser's own shape for "the person said no".
      const no = { code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: 'User denied Geolocation' };
      askFirst(['geolocation']).catch(() => failed?.(no as GeolocationPositionError));
    };
    override(navigator.geolocation, 'getCurrentPosition', locate);
    override(navigator.geolocation, 'watchPosition', (found: unknown, failed?: PositionErrorCallback | null) => {
      locate(found, failed);
      return ++watches;
    });
  }

  function hookSpeech(): void {
    const kinds = window as unknown as Record<string, { prototype?: object } | undefined>;
    for (const kind of [kinds.SpeechRecognition, kinds.webkitSpeechRecognition]) {
      override(kind?.prototype, 'start', function (this: unknown) {
        const recognizer = this as EventTarget;
        askFirst(['speech']).catch(() => {
          // As a recognizer hears a refusal: the error, then the end.
          for (const event of [Object.assign(new Event('error'), { error: 'not-allowed' }), new Event('end')]) recognizer.dispatchEvent(event);
        });
      });
    }
  }

  function hookMotion(): void {
    const listen = window.addEventListener as (this: unknown, type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) => void;
    let asked = false;
    // The readings are events: the first listener for one is the page's way in.
    override(window, 'addEventListener', (type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) => {
      if (!asked && /^device(motion|orientation|orientationabsolute)$/.test(type)) {
        asked = true;
        askFirst(['motion']).catch(() => undefined);
      }
      listen.call(window, type, listener, options);
    });
    const kinds = window as unknown as Record<string, unknown>;
    for (const kind of [kinds.DeviceMotionEvent, kinds.DeviceOrientationEvent]) override(kind, 'requestPermission', () => askFirst(['motion']).catch(() => 'denied'));
  }

  // ---- user ----------------------------------------------------------------------------------------------------------
  // The grant's config supplies id, isOwner, canEdit, can and the colour; profile, email, profiles,
  // access and search go to the shell; every method swallows errors into a default.

  const FALLBACK_COLOR = '#c7c9d1';
  const userConfig = async (): Promise<Record<string, unknown>> => {
    await whenInit();
    return configs.user || {};
  };
  type Profile = Partial<Pick<PagePerson, 'name' | 'avatarUrl'>>;
  let profileCache: Promise<Profile | null> | null = null;
  const profile = (): Promise<Profile | null> =>
    (profileCache ||= userConfig().then((c) =>
      c.profile === true
        ? call<Profile | null>('user', 'profile', {}).catch(() => {
            profileCache = null;
            return {};
          })
        : {},
    ));
  const colorOf = (c: Record<string, unknown>): string => (typeof c.color === 'string' && /^#[0-9a-f]{6}$/.test(c.color) ? c.color : FALLBACK_COLOR);
  const user: FrameServices['user'] = {
    id: () => userConfig().then((c) => (typeof c.id === 'string' ? c.id : null)),
    isOwner: () => userConfig().then((c) => c.owner === true),
    canEdit: () => userConfig().then((c) => c.canEdit === true),
    // Here: with no `can` list, the owner can do anything; otherwise permissions are checked.
    can: (permission: unknown) =>
      userConfig().then((c) => (Array.isArray(c.can) ? typeof permission === 'string' && c.can.indexOf(permission) >= 0 : c.owner === true ? typeof permission === 'string' && permission.length > 0 : null)),
    me: () =>
      Promise.all([userConfig(), profile(), user.email()]).then(
        ([c, p, email]) => ({ id: typeof c.id === 'string' ? c.id : null, name: p?.name ?? '', avatarUrl: p?.avatarUrl ?? null, color: colorOf(c), email, isOwner: c.owner === true, canEdit: c.canEdit === true }),
        () => ({ id: null, name: '', avatarUrl: null, color: FALLBACK_COLOR, email: null, isOwner: false, canEdit: false }),
      ),
    name: () => profile().then((p) => p?.name ?? '', () => ''),
    avatarUrl: () => profile().then((p) => p?.avatarUrl ?? null, () => null),
    email: () => userConfig().then((c) => (c.email === true ? call<string | null>('user', 'email', {}) : null)).catch(() => null),
    profiles: (ids: unknown, options) =>
      call<Record<string, PagePerson> | null>('user', 'profiles', { ids: Array.isArray(ids) ? ids : [ids], ...(options?.roles === true ? { roles: true } : {}) }).catch(() => ({})),
    access: (ids: unknown) => call<Record<string, FrameLevel | null> | null>('user', 'access', { ids: Array.isArray(ids) ? ids : [ids] }).catch(() => ({})),
    search: (q: unknown) => call<PagePerson[] | null>('user', 'search', { q: String(q || '') }).catch(() => []),
  };

  // ---- room ----------------------------------------------------------------------------------------------------------

  let peersNow: PageRoomPeer[] = [];
  let connected = false;

  function isRoomPeer(value: unknown): value is Peer {
    return isRecord(value) && typeof value.peer === 'string' && (value.by === null || typeof value.by === 'string') &&
      typeof value.name === 'string' && value.kind === 'user' && isRecord(value.presence);
  }

  function onRoomEvent(d: Record<string, unknown>): void {
    if (d.kind === 'msg') {
      if (typeof d.topic !== 'string' || typeof d.from !== 'string' || !(d.by === null || typeof d.by === 'string')) return;
      const listeners = roomHandlers.get(d.topic);
      if (!listeners) return;
      const mine = !!init && d.from === init.client;
      const sender: PageRoomSender = { peer: d.from, by: d.by, isMe: mine, sameTab: mine, kind: 'user', guest: false };
      // Room payloads reached the shell through the server's JSON event stream.
      for (const listener of listeners) safely(listener, clone(d.data) as Json, { ...sender });
    } else if (d.kind === 'peers') {
      const peers: unknown[] = Array.isArray(d.peers) ? d.peers : [];
      peersNow = peers.filter(isRoomPeer).map(peer => ({ ...peer, isMe: !!init && peer.peer === init.client }));
      for (const fn of peerHandlers) safely(fn, peersNow.slice());
    } else if (d.kind === 'connection') {
      connected = !!d.connected;
      for (const fn of connHandlers) safely(fn, connected);
    }
  }
  function makeRoom(prefix: string): PageRoom {
    const t = (topic: unknown): string => prefix + String(topic);
    const sendToAgentSession: PageRoom['sendToAgentSession'] = (data, opts) => {
      const o = opts || {};
      const report: (status: PageSendStatus) => void = typeof o.onStatus === 'function' ? o.onStatus : () => {};
      report('sending');
      return call<{ to: string }>('room', 'sendToAgentSession', { data: clone(data), deliver: o.deliver === 'stage' ? 'stage' : 'send' }).then(
        (r) => {
          report('sent');
          return r;
        },
        (e) => {
          report('failed');
          throw e;
        },
      );
    };
    const canSendToAgentSession = (): Promise<boolean> => call<boolean>('room', 'canSendToAgentSession', {});
    return {
      emit: (topic, data) => call<Record<string, never>>('room', 'emit', { topic: t(topic), data: clone(data) }),
      on: (topic, handler: PageRoomMessageListener) => {
        const key = t(topic);
        if (!roomHandlers.has(key)) roomHandlers.set(key, new Set());
        roomHandlers.get(key)!.add(handler);
        return () => roomHandlers.get(key)?.delete(handler);
      },
      presence: patch => call<Record<string, never>>('room', 'presence', { patch: clone(patch || {}) }),
      peers: () => peersNow.slice(),
      onPeers: fn => {
        peerHandlers.add(fn);
        return () => peerHandlers.delete(fn);
      },
      connected: () => connected,
      onConnection: fn => {
        connHandlers.add(fn);
        return () => connHandlers.delete(fn);
      },
      sendToAgentSession,
      canSendToAgentSession,
      // The same two under the names pages written for `window.claude` call. Their check answers with a word, and the
      // send reaches the owner's session without the page leaving, so a true is "available", a false "unavailable".
      // Their `deliver: 'stage'` asks for the text to wait in the chat's input for the person: the wake does that in an
      // app that drafts wakes, and sends it in one that does not, so these sends always go the wake's way. A staged send
      // here would copy the page's data to the clipboard, where the person would paste an object, not a request.
      sendToClaudeSession: (data, opts) => sendToAgentSession(data, { onStatus: (opts || {}).onStatus }),
      canSendToClaudeSession: () => canSendToAgentSession().then((ok) => (ok ? 'available' : 'unavailable')),
      join: (name: unknown) => makeRoom(`${prefix}${String(name)}/`),
    };
  }
  const room = makeRoom('');

  // ---- comments ------------------------------------------------------------------------------------------------------
  // Here: the composer, cards and list are the inner shell's; the page talks to them through `comments.*` calls and
  // `__open_artifacts_comments` events rather than a side channel.

  function cssPath(start: Element | null): string {
    const parts: string[] = [];
    let el = start;
    while (el && el.nodeType === 1 && el !== document.documentElement && parts.length < 12) {
      if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) {
        parts.unshift(`#${el.id}`);
        break;
      }
      let i = 1;
      let sib = el.previousElementSibling;
      for (; sib; sib = sib.previousElementSibling) if (sib.tagName === el.tagName) i++;
      parts.unshift(`${el.tagName.toLowerCase()}:nth-of-type(${i})`);
      el = el.parentElement;
    }
    return parts.join(' > ');
  }
  /** Use the same content box when recording a click and projecting it back into the viewport. */
  function anchorBounds(el: Element) {
    const box = el.getBoundingClientRect();
    if (el !== document.body && el !== document.documentElement) return box;
    const separate = document.scrollingElement !== el;
    const padding = getComputedStyle(el).getPropertyValue('--open-artifacts-comment-tail').trim();
    const tail = /^\d+(?:\.\d+)?px$/.test(padding) ? parseFloat(padding) : 0;
    const across = el.scrollWidth - el.clientWidth > 1;
    const down = el.scrollHeight - el.clientHeight > 1;
    return {
      left: separate ? box.left - el.scrollLeft : box.left,
      top: separate ? box.top - el.scrollTop : box.top,
      width: across ? Math.max(el.scrollWidth, box.width) : box.width,
      height: Math.max(0, (down ? Math.max(el.scrollHeight, box.height) : box.height) - tail),
    };
  }
  function anchorFor(el: Element | null, ev?: Pick<MouseEvent, 'clientX' | 'clientY'>): PageElementAnchor {
    if (!el || !el.getBoundingClientRect) return { path: '', x: 0.5, y: 0.5 };
    const r = anchorBounds(el);
    const x = ev && r.width ? (ev.clientX - r.left) / r.width : 0.5;
    const y = ev && r.height ? (ev.clientY - r.top) / r.height : 0.5;
    const at = { path: cssPath(el), x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    return isPageItself(el) ? { ...at, screen: screenNow() } : { ...at, words: markOf(el) };
  }
  const isPageItself = (el: Element): boolean => el === document.body || el === document.documentElement;
  function labelFor(el: Element | null): string {
    const text = String((el && (el.getAttribute('aria-label') || el.textContent)) || '')
      .replace(/\s+/g, ' ')
      .trim();
    return text ? text.slice(0, 80) : el ? el.tagName.toLowerCase() : 'the page';
  }

  // ---- where a comment is, for the agent -----------------------------------------------------------------------------
  // With every comment the page says what it is on (`place`: the protocol's CommentPlace), in terms the agent finds in
  // the page's file: the element's id, else a selector; what it is; its words; its box in page pixels (the document's
  // CSS pixels from its top-left corner, the scroll included); and the page's layout width then. The shell keeps it in
  // the thread's `location` as `target` and `space`. An older shell leaves the field alone.

  /** An element's tag as a word a person uses. */
  const KIND_OF: Record<string, string> = {
    h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
    p: 'paragraph', a: 'link', img: 'image', picture: 'image', svg: 'graphic', li: 'list item', ul: 'list', ol: 'list',
    td: 'cell', th: 'cell', tr: 'row', input: 'field', textarea: 'field', select: 'field', blockquote: 'quote',
    figcaption: 'caption', pre: 'code', hr: 'rule', body: 'page',
  };
  /** Elements whose words are what a person points at (their box is often the page's width). */
  const WORDY = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'a', 'span', 'label', 'dt', 'dd', 'figcaption', 'blockquote', 'strong', 'em', 'small', 'code', 'b', 'i']);
  const PLACE_ID_MAX = 256;
  const PLACE_LABEL_MAX = 80;
  const tenth = (v: number): number => Math.round(v * 10) / 10 || 0;
  const cutText = (text: string, max: number): string => {
    const chars = Array.from(text.replace(/\s+/g, ' ').trim());
    return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
  };
  /** A selector that finds the element in the page's file: `#id` from the nearest id, a tag, a position only where needed. */
  function selectorFor(start: Element): string {
    const parts: string[] = [];
    let el: Element | null = start;
    while (el && el.nodeType === 1 && el !== document.documentElement && parts.length < 12) {
      if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) {
        parts.unshift(`#${el.id}`);
        break;
      }
      const tag = el.tagName.toLowerCase();
      let i = 1;
      let same = 0;
      for (const sib of el.parentElement ? Array.from(el.parentElement.children) : []) {
        if (sib.tagName !== el.tagName) continue;
        same++;
        if (sib.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) i++;
      }
      parts.unshift(same > 1 ? `${tag}:nth-of-type(${i})` : tag);
      el = el.parentElement;
    }
    let out = parts.join(' > ');
    // Too long for the agent's line: the end of the path, which still finds it.
    while (out.length > PLACE_ID_MAX && parts.length > 1) out = (parts.shift(), parts.join(' > '));
    return out.slice(0, PLACE_ID_MAX);
  }
  /** The box an element shows, viewport pixels: for words, the words (within its box); else its box. */
  function shownRect(el: Element): { left: number; top: number; width: number; height: number } {
    const box = el.getBoundingClientRect();
    if (!WORDY.has(el.tagName.toLowerCase()) || !el.textContent?.trim()) return box;
    const range = document.createRange();
    range.selectNodeContents(el);
    const words = range.getBoundingClientRect();
    const left = Math.max(box.left, words.left);
    const top = Math.max(box.top, words.top);
    const right = Math.min(box.right, words.right);
    const bottom = Math.min(box.bottom, words.bottom);
    return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : box;
  }
  /** The file the page is, under `/_f/<ver>/` (`index.html` for the folder). */
  function pageFile(): string | undefined {
    const m = /^\/_f\/[^/]{1,128}\/(.*)$/.exec(location.pathname);
    if (!m) return undefined;
    let rest = m[1]!;
    try {
      rest = decodeURIComponent(rest);
    } catch {
      // as it is
    }
    return !rest || rest.endsWith('/') ? `${rest}index.html` : rest;
  }
  /** Where a comment on `el` is: the element and the page's space now. */
  function placeOf(start: Element | null): CommentPlace | undefined {
    try {
      let el = start;
      if (!el || el === document.documentElement) el = document.body;
      if (!el || !el.getBoundingClientRect) return undefined;
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role');
      const id = el.id && el.id.length <= PLACE_ID_MAX ? el.id : el === document.body ? 'body' : selectorFor(el);
      const words =
        el.getAttribute('aria-label') ||
        el.getAttribute('alt') ||
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.getAttribute('placeholder') || el.name : '') ||
        (el === document.body ? '' : el.textContent) ||
        el.getAttribute('title') ||
        '';
      const label = cutText(words, PLACE_LABEL_MAX);
      const r = shownRect(el);
      const sx = window.scrollX;
      const sy = window.scrollY;
      const at: Record<string, string> = {};
      const file = pageFile();
      if (file) at.file = file.slice(0, 200);
      const view = location.hash.slice(1);
      if (/^[A-Za-z0-9._~-]{1,128}$/.test(view) && !view.startsWith('comment-')) at.view = view;
      return {
        target: {
          id,
          kind: cutText(role || KIND_OF[tag] || tag, 32),
          ...(label ? { label } : {}),
          bounds: [tenth(r.left + sx), tenth(r.top + sy), tenth(r.width), tenth(r.height)],
        },
        space: { kind: 'page', unit: 'px', width: Math.round(document.documentElement.clientWidth || window.innerWidth), ...(Object.keys(at).length ? { at } : {}) },
      };
    } catch {
      return undefined;
    }
  }
  const finder = wordFinder(() => onPlaceMove());
  /** The element a fallback anchor names now: at its path, or where its words went; else null. */
  function anchorElement(anchor: unknown): Element | null {
    if (!isRecord(anchor) || typeof anchor.path !== 'string') return null;
    return anchor.path ? finder.find(anchor.path, readMark(anchor.words)) : document.body;
  }
  /** The element at a viewport point, else null. */
  const elementAt = (p: PagePoint | null): Element | null => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? document.elementFromPoint(p.x, p.y) : null);
  /** Where a comment on an anchor the page made with `anchorFor` is (its element now); nothing for the page's own anchors. */
  const placeOfAnchor = (anchor: unknown): CommentPlace | undefined => {
    const el = anchorElement(anchor);
    return el ? placeOf(el) : undefined;
  };
  /** `place` for a call's arguments: present only when known. */
  const withPlace = (place: CommentPlace | undefined): { place?: CommentPlace } => (place ? { place } : {});

  /** A document point (or an element: its centre) as a viewport point. */
  function viewportPoint(at: Element | PagePoint | null | undefined): PagePoint | null {
    if (!at) return null;
    if (typeof Element !== 'undefined' && at instanceof Element) {
      const r = at.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return { x: (Number('x' in at ? at.x : 0) || 0) - window.scrollX, y: (Number('y' in at ? at.y : 0) || 0) - window.scrollY };
  }

  // ---- where pins go -------------------------------------------------------------------------------------------------
  // The shell draws the pins; the page reports where they go in viewport points, again whenever it scrolls or resizes
  // A page with custom anchors gives document points; for the fallback's
  // `{path, x, y}` anchors this script finds the element.

  /** The last `placed` map of custom anchors, in document points. */
  let placedDoc: Record<string, Element | PagePoint | null> | null = null;
  /** The threads the shell sent last. */
  let shellThreads: PageThreadPin[] = [];
  /** The fallback composer's anchor, while it is open. */
  let fallbackDraft: PageElementAnchor | null = null;
  let placeFrame = 0;
  let placeQueued = false;
  let placeObserver: MutationObserver | null = null;

  function pinsShown(): boolean {
    if (anchors) return !!placedDoc && (commentsMode || (anchors.callbacks.pinsOutsideMode === true && shellThreads.length > 0));
    return fallbackOn || !!fallbackDraft;
  }
  /** The element an anchor's pin is on, while it shows: not in a hidden part, behind a dialog, or on another screen. */
  function shownAnchorElement(anchor: unknown): Element | null {
    if (!isRecord(anchor)) return null;
    const el = anchor.path ? anchorElement(anchor) : document.documentElement;
    if (!el) return null;
    if (isPageItself(el)) {
      const made = readScreen(anchor.screen);
      return made && isOtherScreen(made, screenNow()) ? null : el;
    }
    const dialog = Array.from(document.querySelectorAll('dialog:modal')).pop();
    return isSeen(el) && (!dialog || dialog.contains(el)) ? el : null;
  }
  function fallbackPoint(anchor: unknown): PagePoint | null {
    const el = shownAnchorElement(anchor);
    if (!el || !isRecord(anchor)) return null;
    const r = anchorBounds(el);
    if (!r.width && !r.height) return null;
    const fx = typeof anchor.x === 'number' && Number.isFinite(anchor.x) ? anchor.x : 0.5;
    const fy = typeof anchor.y === 'number' && Number.isFinite(anchor.y) ? anchor.y : 0.5;
    return { x: r.left + r.width * fx, y: r.top + r.height * fy };
  }
  function sendPlaced(): void {
    placeQueued = false;
    placeFrame = 0;
    if (!pinsShown()) return;
    const map: Record<string, PagePoint | null> = {};
    if (anchors) {
      for (const k of Object.keys(placedDoc || {})) map[k] = placedDoc![k] ? viewportPoint(placedDoc![k]) : null;
    } else {
      for (const t of shellThreads) map[t.id] = fallbackPoint(t.anchor);
      if (fallbackDraft) map.composer = fallbackPoint(fallbackDraft);
      markOpenAnchor();
    }
    post({ __open_artifacts_comments_placed: true, map, registration: anchors?.registration });
  }
  /** A report soon: after the current task (a microtask), or on the next frame (scroll, resize, DOM changes). */
  function queuePlaced(frame = false): void {
    if (frame) {
      if (!placeFrame) placeFrame = requestAnimationFrame(sendPlaced);
      return;
    }
    if (placeQueued) return;
    placeQueued = true;
    queueMicrotask(sendPlaced);
  }
  const onPlaceMove = (): void => {
    if (pinsShown()) queuePlaced(true);
  };
  window.addEventListener('scroll', onPlaceMove, { capture: true, passive: true });
  window.addEventListener('resize', onPlaceMove);
  /** The fallback's pins follow the page's layout while comment mode is on. */
  function watchLayout(on: boolean): void {
    if (on && !placeObserver && typeof MutationObserver === 'function' && document.body) {
      placeObserver = new MutationObserver((changes) => {
        if (changes.some((change) => change.type !== 'attributes')) finder.changed();
        onPlaceMove();
      });
      finder.changed();
      placeObserver.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      // What fades or slides in changes nothing in the document while it does.
      for (const type of MOVED) document.addEventListener(type, onPlaceMove);
    } else if (!on && placeObserver) {
      placeObserver.disconnect();
      placeObserver = null;
      for (const type of MOVED) document.removeEventListener(type, onPlaceMove);
      finder.stop();
    }
  }
  const MOVED = ['transitionrun', 'transitionend', 'animationend'];

  const sendListeners = new Set<PageCommentListener>();

  function commentResponseText(value: unknown, maxBytes: number): string | undefined {
    if (typeof value !== 'string' || value.length > maxBytes || !value.trim()) return undefined;
    return enc.encode(value).length <= maxBytes ? value : undefined;
  }

  async function answerCommentSend(ticket: string, payload: PageCommentSend): Promise<void> {
    let reply: string | undefined;
    for (const listener of [...sendListeners]) {
      if (!sendListeners.has(listener)) continue;
      try {
        const result = await listener(payload);
        if (result?.handled === true) {
          post({ __open_artifacts_comments_sent: true, ticket, handled: true, reply: commentResponseText(result.reply, 500) });
          return;
        }
        reply ??= commentResponseText(result?.reply, 500);
      } catch {
        // Other listeners and the person's original send can still proceed.
      }
    }
    post({ __open_artifacts_comments_sent: true, ticket, handled: false, reply });
  }
  let fallbackOn = false;
  let commentColor: unknown;
  let composing = false;
  function cursorRules(): string {
    let cursor = 'crosshair';
    const rgb = typeof commentColor === 'string' && commentColor.startsWith('#') ? commentColor.slice(1) : '';
    if (rgb.length === 6 && !/[^a-f0-9]/i.test(rgb)) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><path d="M3 25V13a11 11 0 1 1 11 11H8Z" stroke="white" stroke-width="2" fill="#${rgb}"/></svg>`;
      cursor = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 3 25, crosshair`;
    }
    return `*, *::before, *::after { cursor: ${cursor} !important; }
      ::highlight(${QUOTE_HIGHLIGHT}) { background-color: rgba(245, 158, 11, 0.35); }
      iframe, object, embed, ::part(artifact-frame) { pointer-events: none !important; }`;
  }
  let cursorStyle: HTMLStyleElement | null = null;
  /** The outline of the element under the pointer while commenting, as in the editors. */
  let hoverBox: HTMLDivElement | null = null;
  let hoverFrame = 0;
  let hoverTarget: Element | null = null;
  function fallbackTarget(ev: Event): Element | null {
    const target = ev.target as Node | null;
    return target && target.nodeType === 1 ? (target as Element) : (target && target.parentElement) || null;
  }
  function paintHover(): void {
    hoverFrame = 0;
    const el = hoverTarget;
    if (!el || el === document.documentElement || el === document.body || !el.getBoundingClientRect) {
      if (hoverBox) hoverBox.style.display = 'none';
      return;
    }
    hoverBox ??= frameOnPage('solid');
    showFrame(hoverBox, el.getBoundingClientRect());
  }
  /** A frame over the page in the comments' colour, which no press lands on. */
  function frameOnPage(line: 'solid' | 'dashed'): HTMLDivElement {
    const frame = document.createElement('div');
    frame.setAttribute('aria-hidden', 'true');
    Object.assign(frame.style, {
      position: 'fixed',
      zIndex: '2147483647',
      pointerEvents: 'none',
      boxSizing: 'border-box',
      border: `2px ${line} rgba(245, 158, 11, 0.8)`,
      borderRadius: '2px',
    });
    document.documentElement.append(frame);
    return frame;
  }
  function showFrame(frame: HTMLDivElement, r: Box): void {
    Object.assign(frame.style, { display: 'block', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  /** The box a person draws, and the area of the comment that is being written or is open. */
  let areaBox: HTMLDivElement | null = null;
  let drawing = false;
  const QUOTE_HIGHLIGHT = 'open-artifacts-comment';
  function showArea(box: Box | null): void {
    if (!box) return void (areaBox && (areaBox.style.display = 'none'));
    if (!areaBox) {
      areaBox = frameOnPage('dashed');
      areaBox.setAttribute('data-comment-area', '');
      areaBox.style.background = 'rgba(245, 158, 11, 0.12)';
    }
    showFrame(areaBox, box);
  }
  /** Shows what the open comment is on, when that is less than its element: an area, or words. */
  function markOpenAnchor(): void {
    const anchor = fallbackDraft ?? shellThreads.find((t) => t.active)?.anchor;
    const el = isRecord(anchor) && (anchor.area || anchor.quote) ? shownAnchorElement(anchor) : null;
    const { area, quote } = isRecord(anchor) && el ? anchor : {};
    const shares = readShares(area);
    if (!drawing) showArea(el && shares ? boxOfShares(shares, anchorBounds(el)) : null);
    if (typeof Highlight !== 'function' || !CSS.highlights) return;
    const kept = readKept(quote);
    const words = el && kept ? findKept(kept, el) : null;
    if (words) CSS.highlights.set(QUOTE_HIGHLIGHT, new Highlight(words));
    else CSS.highlights.delete(QUOTE_HIGHLIGHT);
  }
  function fallbackMove(ev: MouseEvent): void {
    const target = fallbackTarget(ev);
    hoverTarget = target?.closest('[data-comment-pass]') ? null : target;
    if (!hoverFrame) hoverFrame = requestAnimationFrame(paintHover);
  }
  function fallbackLeave(): void {
    hoverTarget = null;
    if (hoverBox) hoverBox.style.display = 'none';
  }
  interface Composed {
    label: string;
    detail?: string;
    /** Drawn or selected on purpose: it takes the place of a comment being written. */
    area?: boolean;
    place: CommentPlace | undefined;
  }
  function compose(anchor: PageElementAnchor, at: PagePoint, { place, ...what }: Composed): void {
    fallbackLeave();
    call<{ opened: boolean }>('comments', 'compose', { anchor, at, click: true, ...what, ...withPlace(place) })
      .then((r) => {
        // Alt may be let go before the composer has opened; what it is on still shows until it closes.
        if (!fallbackOn && !composing) return;
        if (r.opened) {
          fallbackDraft = anchor;
          watchLayout(true);
        }
        queuePlaced();
      })
      .catch(() => {});
  }
  function composeAt(el: Element | null, x: number, y: number): void {
    if (el?.closest('[data-uncommentable]')) return;
    compose(anchorFor(el, { clientX: x, clientY: y }), { x, y }, { label: labelFor(el), place: placeOf(el) });
  }
  /** A comment on a drawn box: on the element it is of, with the box as its place. */
  function composeArea(drawn: Box, x: number, y: number): void {
    if (drawn.width < SMALLEST_AREA || drawn.height < SMALLEST_AREA) return;
    const el = elementOfArea(drawn, anchorBounds) ?? document.body;
    const shares = sharesOf(drawn, el, anchorBounds);
    if (!shares) return;
    const at = anchorFor(el, { clientX: x, clientY: y });
    const held = heldChildren(el, drawn, anchorBounds);
    // The words of an area are those of its parts, and they may come and go.
    const anchor: PageElementAnchor = { ...at, ...(at.words && held.length ? { words: { tag: at.words.tag } } : {}), area: shares };
    const box = boxOfShares(shares, anchorBounds(el));
    const parts = held.length ? ` \u00b7 ${held.length} element${held.length > 1 ? 's' : ''}` : '';
    const name = isPageItself(el) ? 'the page' : labelFor(el);
    const words = areaInWords(el, box, anchorBounds);
    const place = placeOf(el);
    if (place?.target) place.target.bounds = [tenth(box.left + window.scrollX), tenth(box.top + window.scrollY), tenth(box.width), tenth(box.height)];
    compose(anchor, { x, y }, { label: `${name.slice(0, PLACE_LABEL_MAX - parts.length)}${parts}`, ...(words ? { detail: `Marked area: ${words}` } : {}), area: true, place });
  }
  /** A comment on selected words, quoted for the agent; false when they are in a field, or none show. */
  function composeQuote(range: Range, x: number, y: number): boolean {
    const quote = quoteOf(range);
    const root = range.commonAncestorContainer;
    const el = root.nodeType === 1 ? (root as Element) : root.parentElement;
    if (!quote || !el || el.closest('[data-uncommentable]') || root.getRootNode() !== document) return false;
    const kept = keep(range, el);
    const place = placeAmong(range, el);
    const which = place ? `\n(place ${place[0]} of ${place[1]} with these words in this element)` : '';
    compose({ ...anchorFor(el, { clientX: x, clientY: y }), ...(kept ? { quote: kept } : {}) }, { x, y }, { label: labelFor(el), detail: `Selected text: ${quote}${which}`, area: true, place: placeOf(el) });
    return true;
  }
  /** What the keyboard commented on last: the focus goes back there from the shell. */
  let keyedStop: Element | null = null;
  function composeByKey(el: Element, x: number, y: number): void {
    keyedStop = el;
    composeAt(el, x, y);
  }
  const giveFocusBack = (): void => {
    const el = keyedStop;
    keyedStop = null;
    if (document.activeElement === document.body && (el instanceof HTMLElement || el instanceof SVGElement) && el.isConnected) el.focus({ preventScroll: true });
  };

  // A distinct spelling of zero lets a page take back a stop by setting its own tabIndex, even to zero.
  const temporaryTab = '+0';
  const commentStops = new Set<Element>();
  const skipTab = [
    '[aria-hidden="true"]', '[inert]', '[hidden]', '[data-uncommentable]', '[data-comment-pass]',
    'button,input,select,textarea,summary,label,a[href],[contenteditable]:not([contenteditable="false" i])',
    ...'button link switch application checkbox radio radiogroup textbox searchbox combobox grid listbox menu menubar slider spinbutton tab tablist toolbar tree treegrid'
      .split(' ').map(role => `[role="${role}"]`),
  ].join(',');
  const blocks = 'h1,h2,h3,h4,h5,h6,p,pre';
  function clearCommentStops(): void {
    for (const el of commentStops) {
      if (el.getAttribute('tabindex') === temporaryTab) el.removeAttribute('tabindex');
    }
    commentStops.clear();
  }
  function canTabTo(el: Element): boolean {
    if (el.hasAttribute('tabindex') || el.closest(skipTab) || el.parentElement?.closest(`${blocks},svg`)) return false;
    if (el.matches('img[alt=""]')) return false;
    if (el.matches('svg') && !el.matches('[role="img"],[aria-label],[aria-labelledby]') && !el.querySelector('title,text')) return false;
    const row = el.matches('tr') && !el.querySelector(`table,ul,ol,${blocks}`);
    if (!row && !el.matches(`img,svg,canvas,${blocks}`) && !Array.from(el.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) return false;
    const box = el.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) return false;
    if (el.checkVisibility) return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const style = getComputedStyle(el);
    return style.visibility === 'visible' && style.opacity !== '0';
  }
  function tabThroughContent(): void {
    clearCommentStops();
    const scope = document.querySelector('dialog:modal') ?? document.body;
    if (!scope) return;
    const targets = scope.querySelectorAll(`${blocks},blockquote,article,section,div,span,li,figcaption,td,th,tr,canvas,img,svg`);
    const visible = Array.from(targets).filter(canTabTo);
    for (const el of visible) {
      el.setAttribute('tabindex', temporaryTab);
      commentStops.add(el);
    }
  }
  function commentKey(ev: KeyboardEvent): void {
    if (composing || ev.isComposing || ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (ev.key === 'Tab') return tabThroughContent();
    const el = document.activeElement;
    if (ev.key !== 'Enter' || ev.shiftKey || !el || !commentStops.has(el) || el.getAttribute('tabindex') !== temporaryTab || el.closest(skipTab)) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.repeat) return;
    if (!visibleMiddle(el)) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const box = el.getBoundingClientRect();
    const at = visibleMiddle(el) ?? { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    composeByKey(el, at.x, at.y);
  }
  function commentFocus(ev: FocusEvent): void {
    const el = fallbackTarget(ev);
    if (!el || !commentStops.has(el)) return;
    if (ev.type === 'focusout') return fallbackLeave();
    hoverTarget = el;
    if (!hoverFrame) hoverFrame = requestAnimationFrame(paintHover);
  }
  /** Ends the pointer's and the keys' part of the fallback. */
  let endPlacing: (() => void) | null = null;
  function placeByPointerAndKeys(): () => void {
    const keys = new AbortController();
    const endPointer = watchPointer({
      leaves: (el) => el.closest('[data-comment-pass]') !== null,
      press: (el, x, y, byKey) => {
        keyedStop = null;
        const box = el?.getBoundingClientRect();
        const outside = !!box && (x < box.left || x > box.right || y < box.top || y > box.bottom);
        const middle = byKey && outside && el ? visibleMiddle(el) : null;
        if (byKey && el) composeByKey(el, middle?.x ?? x, middle?.y ?? y);
        else composeAt((el && wordsOverScene(el)) ?? el, x, y);
      },
      drawing: (box) => {
        drawing = !!box;
        fallbackLeave();
        showArea(box);
      },
      drawn: composeArea,
      selected: composeQuote,
    });
    enterOnOwnStops(() => fallbackOn && !composing, composeByKey, keys.signal);
    window.addEventListener('focus', giveFocusBack, { signal: keys.signal });
    window.addEventListener('pointerdown', () => (keyedStop = null), { capture: true, signal: keys.signal });
    // A page that holds the pointer, as a game does, gives it up to comment and has it back after.
    const locked = document.pointerLockElement;
    if (locked) document.exitPointerLock();
    return () => {
      endPointer();
      keys.abort();
      drawing = false;
      showArea(null);
      if (typeof Highlight === 'function') CSS.highlights?.delete(QUOTE_HIGHLIGHT);
      if (locked?.isConnected && document.hasFocus()) void Promise.resolve(locked.requestPointerLock()).catch(() => {});
    };
  }
  function setFallback(on: boolean): void {
    if (on === fallbackOn) {
      if (cursorStyle) cursorStyle.textContent = cursorRules();
      return;
    }
    fallbackOn = on;
    if (on) {
      endPlacing = placeByPointerAndKeys();
      document.addEventListener('mousemove', fallbackMove, true);
      document.addEventListener('mouseleave', fallbackLeave);
      document.addEventListener('scroll', fallbackLeave, true);
      window.addEventListener('keydown', commentKey, true);
      document.addEventListener('focusin', commentFocus);
      document.addEventListener('focusout', commentFocus);
      cursorStyle = document.createElement('style');
      cursorStyle.textContent = cursorRules();
      document.head.append(cursorStyle);
      watchLayout(true);
      queuePlaced();
    } else {
      endPlacing?.();
      endPlacing = null;
      document.removeEventListener('mousemove', fallbackMove, true);
      document.removeEventListener('mouseleave', fallbackLeave);
      document.removeEventListener('scroll', fallbackLeave, true);
      window.removeEventListener('keydown', commentKey, true);
      document.removeEventListener('focusin', commentFocus);
      document.removeEventListener('focusout', commentFocus);
      clearCommentStops();
      cursorStyle?.remove();
      cursorStyle = null;
      fallbackLeave();
      if (!composing) fallbackDraft = null;
      if (fallbackDraft) queuePlaced();
      else watchLayout(false);
    }
  }

  function onCommentsEvent(d: Record<string, unknown>): void {
    const current = anchors;
    if (d.registration !== undefined && current?.registration !== d.registration) return;
    const cb = current && current.callbacks;
    if (d.op === 'mode') {
      commentsMode = !!d.on;
      commentColor = d.color;
      if (!commentsMode) {
        composing = false;
        current?.draftIds.clear();
      }
      if (cb && typeof cb.mode === 'function') safely(() => cb.mode?.(commentsMode));
      else if (!anchors) setFallback(commentsMode);
      if (commentsMode) queuePlaced();
    } else if (d.op === 'threads') {
      const rows: unknown[] = Array.isArray(d.threads) ? d.threads : [];
      shellThreads = [];
      for (const row of rows) {
        if (!isRecord(row) || typeof row.id !== 'string' || !row.id || row.id.length > 256) continue;
        shellThreads.push({ id: row.id, anchor: row.anchor, resolved: row.resolved === true, active: row.active === true });
      }
      if (cb?.threads) safely(() => cb.threads?.(clone(shellThreads)));
      queuePlaced();
    } else if (d.op === 'drafts' && current && cb?.drafts && Array.isArray(d.drafts)) {
      const next: PageAnchorDraft[] = [];
      current.draftIds.clear();
      for (const item of d.drafts) {
        if (!isRecord(item) || typeof item.id !== 'string' || !item.id || typeof item.anchor !== 'string') continue;
        current.draftIds.add(item.id);
        next.push({ id: item.id, anchor: item.anchor, open: item.open === true });
      }
      safely(() => cb.drafts?.(next));
    } else if (d.op === 'posted' && cb?.posted && Array.isArray(d.ids)) {
      const saved = d.ids.filter((id): id is string => typeof id === 'string' && id.length > 0);
      if (saved.length) safely(() => cb.posted?.(saved));
    } else if (d.op === 'reveal') {
      if (!current) return revealFallback(d.id);
      const id = d.id;
      if (!cb?.reveal || typeof id !== 'string') return;
      const known = new Set(current.draftIds);
      for (const pin of shellThreads) known.add(pin.id);
      if (!known.has(id)) return;
      if (d.group !== true) return safely(() => cb.reveal?.(id));
      const ids = Array.isArray(d.ids) ? d.ids.filter((key): key is string => typeof key === 'string' && known.has(key)) : [];
      safely(() => cb.reveal?.(id, { group: true, ids: ids.length ? ids : [id], ...(d.whole === true ? { whole: true } : {}) }));
    } else if (d.op === 'composing') {
      composing = d.state === true;
      if (composing) {
        clearCommentStops();
        fallbackLeave();
      } else if (d.state === false) {
        fallbackDraft = null;
        if (!current) markOpenAnchor();
        if (!fallbackOn) watchLayout(false);
      }
      const state = typeof d.state === 'boolean' ? d.state : null;
      if (cb && typeof cb.composing === 'function') safely(() => cb.composing?.(state));
    } else if (d.op === 'words') {
      // The person takes up the shell's offer to comment on the words they selected.
      const words = current ? null : selectedWords();
      if (words && !composeQuote(words.range, words.x, words.y)) composeAt(words.el, words.x, words.y);
    } else if (d.op === 'move') {
      void answerMove(cb, d);
    } else if (d.op === 'send') {
      // The person sent a comment to the agent from the shell: a page that handles it itself says so (and, while its
      // listeners work, that it is on it, so the shell waits).
      if (typeof d.ticket !== 'string' || !isRecord(d.payload)) return;
      if (sendListeners.size) post({ __open_artifacts_comments_sent: true, ticket: d.ticket, pending: true });
      void answerCommentSend(d.ticket, d.payload);
    }
  }

  /** A fallback thread brought into view: its slide turned to, its element scrolled to, then its pin follows. */
  function revealFallback(id: unknown): void {
    const t = shellThreads.find((x) => x.id === id);
    if (!t || !isRecord(t.anchor)) return;
    const { anchor } = t;
    const show = (): void => {
      if (anchor.path) anchorElement(anchor)?.scrollIntoView({ block: 'center', inline: 'nearest' });
      queuePlaced(true);
    };
    const el = anchor.path ? anchorElement(anchor) : null;
    if (!el || !turnToSlideOf(el, show)) show();
  }

  // Alt held over the page comments with the mode off. The composer it opens stays when Alt is let go.
  watchAlt({
    ready: () => commentsOffered && !anchors && !commentsMode,
    held: (on) => setFallback(!anchors && (on || commentsMode)),
  });

  /** A pin dropped at a viewport point: the page's `move` callback names the anchor there (within two seconds). */
  async function answerMove(cb: FrameAnchorCallbacks | null, d: Record<string, unknown>): Promise<void> {
    const refuse = (): void => post({ __open_artifacts_comments_moved: true, n: d.n, refused: true });
    if (!cb || typeof cb.move !== 'function' || typeof d.x !== 'number' || !Number.isFinite(d.x) || typeof d.y !== 'number' || !Number.isFinite(d.y)) return refuse();
    try {
      const answer = await Promise.race([
        Promise.resolve(cb.move(String(d.id), { x: d.x + window.scrollX, y: d.y + window.scrollY })),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
      ]);
      if (!answer || typeof answer !== 'object' || typeof answer.anchor !== 'string') return refuse();
      post({
        __open_artifacts_comments_moved: true,
        n: d.n,
        anchor: answer.anchor,
        ...withPlace(placeOf(elementAt({ x: d.x, y: d.y }))),
        ...(typeof answer.label === 'string' ? { label: answer.label } : {}),
        ...(typeof answer.detail === 'string' ? { detail: answer.detail } : {}),
      });
    } catch {
      refuse();
    }
  }

  const comments: FrameComments = {
    openComposer: (opts) => {
      const el: Element | null = (opts && opts.element) || null;
      const r = el ? anchorBounds(el) : null;
      return call<{ opened: boolean }>('comments', 'compose', {
        anchor: el ? anchorFor(el) : { path: '', x: 0.5, y: 0.5 },
        at: r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null,
        label: el ? labelFor(el) : 'the page',
        ...withPlace(placeOf(el)),
      });
    },
    anchorFor: (el: Element) => anchorFor(el),
    create: (o) => call<{ threadId: string; commentId: string }>('comments', 'create', { anchor: clone(o && o.anchor), text: o && o.text, label: o && o.label, ...withPlace(placeOfAnchor(o && o.anchor)) }).then((r) => ({ threadId: r.threadId, commentId: r.commentId })),
    reply: (a: string | { threadId: string; text: string }, b?: string) => {
      const o = typeof a === 'object' && a ? a : { threadId: a, text: b };
      return call<{ threadId: string; commentId: string }>('comments', 'reply', { threadId: o.threadId, text: o.text }).then((r) => ({ threadId: r.threadId, commentId: r.commentId }));
    },
    resolve: (threadId: string, resolved?: boolean) => call('comments', 'resolve', { threadId, resolved: resolved !== false }).then(() => {}),
    delete: (threadId: string, commentId?: string) => call('comments', 'delete', { threadId, commentId }).then(() => {}),
    list: () => call<{ threads: PageCommentThread[] }>('comments', 'list', {}).then((r) => r.threads),
    sendToAgent: (o) => call('comments', 'sendToAgent', { ...clone(o || {}), ...withPlace(o && !o.threadId ? placeOfAnchor(o.anchor) : undefined) }),
    canSendToAgent: () => call('comments', 'canSendToAgent', {}),
    agentStatus: () => call('comments', 'agentStatus', {}),
    onSendToAgent: (fn) => {
      sendListeners.add(fn);
      return () => sendListeners.delete(fn);
    },
    customAnchors: (callbacks) => {
      for (const prop of ['drafts', 'posted'] as const) {
        if (callbacks?.[prop] !== undefined && typeof callbacks[prop] !== 'function') {
          return Promise.reject(new TypeError(`customAnchors: ${prop} must be a function.`));
        }
      }
      const mine = { callbacks: callbacks ?? {}, registration: ++anchorSerial, draftIds: new Set<string>() };
      const detach = (): void => {
        if (anchors !== mine) return;
        anchors = null;
        mine.draftIds.clear();
        placedDoc = null;
        setFallback(commentsMode);
      };
      anchors = mine;
      placedDoc = null;
      setFallback(false);
      const ctl: PageAnchorController = {
        // While registered, compose is the viewer's click (the shell turns comment mode on, or closes what is open).
        compose: (anchor, at, opts) => {
          if (anchors !== mine) return Promise.resolve({ opened: false });
          const o = opts || {};
          const point = viewportPoint(at);
          const el = typeof Element !== 'undefined' && at instanceof Element ? at : elementAt(point);
          return call<{ opened: boolean }>('comments', 'compose', { anchor: clone(anchor), at: point, label: o.label, detail: o.detail, area: !!o.area, click: true, ...withPlace(el ? placeOf(el) : undefined) });
        },
        open: (id, at) => anchors === mine
          ? call('comments', 'open', { id, at: viewportPoint(at), registration: mine.registration })
          : Promise.resolve({ opened: false }),
        // Kept in document points: reported now, and again on every scroll and resize.
        placed: (map) => {
          if (anchors !== mine) return;
          const doc: Record<string, Element | PagePoint | null> = {};
          for (const k of Object.keys(map || {})) {
            const v = map[k];
            doc[k] = v && typeof v === 'object' ? (typeof Element !== 'undefined' && v instanceof Element ? v : { x: Number('x' in v ? v.x : undefined), y: Number('y' in v ? v.y : undefined) }) : null;
          }
          placedDoc = doc;
          queuePlaced();
        },
        domAnchor: (el: Element, ev?: MouseEvent) => anchorFor(el, ev),
        exitMode: () => {
          if (anchors === mine) void call('comments', 'mode', { on: false }).catch(() => {});
        },
        release: () => {
          if (anchors !== mine) return;
          detach();
          void call('comments', 'custom', { on: false, registration: mine.registration }).catch(() => {});
        },
        areas: undefined,
      };
      return call('comments', 'custom', {
        on: true,
        registration: mine.registration,
        pins: callbacks?.pinsOutsideMode === true,
        move: typeof callbacks?.move === 'function',
        drafts: typeof callbacks?.drafts === 'function',
        posted: typeof callbacks?.posted === 'function',
      }).then(() => ctl, (error: unknown) => {
        detach();
        throw error;
      });
    },
  };

  // ---- sample: loaded on first use ------------------------------------------------------------------------------------

  let sampleModule: SampleModule | null = null;
  let sampleLoading: Promise<SampleModule | null> | null = null;
  const sampleHost: SampleHost = {
    framed,
    config: () => configs.sample || {},
    budget: () => timeoutOf('sample', 'sample')[0],
    id: () => {
      crypto.getRandomValues(salt);
      return `a${salt[0]!.toString(36)}.${++seq}`;
    },
    send: (id, method, args, activation) => {
      if (!framed) return false;
      const msg: Record<string, unknown> = { __frame_cap: true, cap: 'sample', id, method, args };
      if (brokerGen !== undefined) msg.brokerGen = brokerGen;
      try {
        if (activation) parentWin.postMessage(msg, { targetOrigin: SHELL, includeUserActivation: true } as WindowPostMessageOptions);
        else parentWin.postMessage(msg, SHELL);
        return true;
      } catch {
        return false;
      }
    },
    route: (id, handler) => {
      if (handler) sampleRoutes.set(id, handler);
      else sampleRoutes.delete(id);
    },
  };

  /**
   * sample.ts, once: a script of the page's origin that hands its factory to a one-time global. null when it did not
   * load (a later call tries again).
   */
  function loadSample(): Promise<SampleModule | null> {
    if (sampleModule) return Promise.resolve(sampleModule);
    if (sampleLoading) return sampleLoading;
    sampleLoading = new Promise((resolve) => {
      const slot = '__openArtifactsSample';
      let over = false;
      const done = (): void => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        Reflect.deleteProperty(window, slot);
        if (!sampleModule) sampleLoading = null;
        resolve(sampleModule);
      };
      const timer = setTimeout(done, SAMPLE_LOAD_MS);
      Object.defineProperty(window, slot, {
        configurable: true,
        value: (factory: (host: SampleHost) => SampleModule) => {
          if (!sampleModule) sampleModule = factory(sampleHost);
          done();
        },
      });
      const script = document.createElement('script');
      script.src = SAMPLE_SRC;
      script.async = true;
      script.addEventListener('load', done);
      script.addEventListener('error', done);
      (document.head || document.documentElement).appendChild(script);
    });
    return sampleLoading;
  }

  const sampleMissing = (): Promise<never> => Promise.reject({ code: 'upstream_error', message: 'The page side of sample did not load.' });
  /** Whether the call's signal is already aborted (read as the page calls, before sample.ts may have loaded). */
  const abortedSignal = (options: unknown): boolean => {
    try {
      return isRecord(options) && typeof AbortSignal !== 'undefined' && options.signal instanceof AbortSignal && options.signal.aborted;
    } catch {
      return false;
    }
  };
  /** Calls made while sample.ts loads: at most as many as the shell would hold at once (running and waiting). */
  let sampleEarly = 0;
  const sampleCall = (json: boolean) => (input: unknown, options?: unknown): Promise<unknown> => {
    const aborted = abortedSignal(options);
    if (sampleModule) return sampleModule.call(input, options, json, aborted);
    if (sampleEarly >= SAMPLE_MAX_EARLY) {
      return Promise.reject({ code: 'queue_overflow', message: `At most ${SAMPLE_MAX_EARLY} sample calls may wait while the page side of sample loads.` });
    }
    sampleEarly++;
    return loadSample().then(
      (m) => {
        sampleEarly--;
        return m ? m.call(input, options, json, aborted) : sampleMissing();
      },
      (error: unknown) => {
        sampleEarly--;
        throw error;
      },
    );
  };
  /** `openArtifacts.sample` and what `use("sample")` resolves with: a function, with `json` and `limits` on it. */
  const sample = Object.freeze(
    Object.assign(sampleCall(false), {
      json: sampleCall(true),
      limits: (): Promise<SampleLimits> => (sampleModule ? sampleModule.limits() : loadSample().then((m) => (m ? m.limits() : sampleMissing()))),
    }),
  ) as unknown as SampleFunction;

  // ---- mcp: loaded on first use (client/mcp.ts; the inner shell keeps the cache and the watches) ----------------------

  let mcpModule: McpPageModule | null = null;
  let mcpLoading: Promise<McpPageModule | null> | null = null;
  const mcpHost: McpPageHost = {
    framed,
    config: () => configs.mcp || {},
    id: () => {
      crypto.getRandomValues(salt);
      return `c${salt[0]!.toString(36)}.${++seq}`;
    },
    send: (id, method, args) => {
      if (!framed) return false;
      const msg: Record<string, unknown> = { __frame_cap: true, cap: 'mcp', id, method, args };
      if (brokerGen !== undefined) msg.brokerGen = brokerGen;
      try {
        parentWin.postMessage(msg, SHELL);
        return true;
      } catch {
        return false;
      }
    },
    // The shell's answers about a call come back by its id, as sample's do.
    route: (id, handler) => sampleHost.route(id, handler),
  };
  function loadMcp(): Promise<McpPageModule | null> {
    if (mcpModule) return Promise.resolve(mcpModule);
    if (mcpLoading) return mcpLoading;
    mcpLoading = new Promise((resolve) => {
      const slot = '__openArtifactsMcp';
      let over = false;
      const done = (): void => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        Reflect.deleteProperty(window, slot);
        if (!mcpModule) mcpLoading = null;
        resolve(mcpModule);
      };
      const timer = setTimeout(done, SAMPLE_LOAD_MS);
      Object.defineProperty(window, slot, {
        configurable: true,
        value: (factory: (host: McpPageHost) => McpPageModule) => {
          if (!mcpModule) mcpModule = factory(mcpHost);
          done();
        },
      });
      const script = document.createElement('script');
      script.src = MCP_SRC;
      script.async = true;
      script.addEventListener('load', done);
      script.addEventListener('error', done);
      (document.head || document.documentElement).appendChild(script);
    });
    return mcpLoading;
  }
  const mcpMissing = (): Error => frameError('upstream_error', 'The page side of mcp did not load.', { retryable: true }, 'McpError');
  type McpMethod = (...args: unknown[]) => unknown;
  const viaMcp = (name: 'callTool' | 'listTools' | 'describeTool') => (...args: unknown[]): Promise<unknown> =>
    mcpModule ? ((mcpModule[name] as McpMethod)(...args) as Promise<unknown>) : loadMcp().then((m) => (m ? (m[name] as McpMethod)(...args) : Promise.reject(mcpMissing())));
  const mcpPermission = (server: string): Promise<PagePermissionState> =>
    call<unknown>('mcp', 'state', {}).then(
      (state) => {
        const v = isRecord(state) && isRecord(state.servers) ? state.servers[server] : undefined;
        return v === 'granted' || v === 'denied' || v === 'prompt' ? v : 'unavailable';
      },
      () => 'unavailable' as const,
    );
  /** `openArtifacts.mcp`, there from the start: each method waits for client/mcp.ts the first time. */
  const mcp: Record<string, unknown> = Object.freeze({
    callTool: viaMcp('callTool'),
    listTools: viaMcp('listTools'),
    describeTool: viaMcp('describeTool'),
    invalidate: (...args: unknown[]): void => {
      if (mcpModule) return (mcpModule.invalidate as McpMethod)(...args) as void;
      void loadMcp().then((m) => m && (m.invalidate as McpMethod)(...args));
    },
    watchTool: (...args: unknown[]): (() => void) => {
      if (mcpModule) return (mcpModule.watchTool as McpMethod)(...args) as () => void;
      let stop: (() => void) | null = null;
      let off = false;
      void loadMcp().then((m) => {
        if (off) return;
        if (m) stop = (m.watchTool as McpMethod)(...args) as () => void;
        else if (typeof args[3] === 'function') (args[3] as McpMethod)({ type: 'error', error: mcpMissing() });
      });
      return () => {
        off = true;
        stop?.();
      };
    },
    server: (name: unknown): object => {
      if (typeof name !== 'string' || !name) throw frameError('bad_request', 'mcp.server(name): the connector\'s name, as declared.', null, 'McpError');
      return new Proxy(Object.freeze({}), {
        get: (_t, tool) => {
          if (typeof tool !== 'string' || tool === 'then' || tool === 'toJSON') return undefined;
          return (input?: unknown, options?: unknown) => ((mcp.callTool as McpMethod)(name, tool, input, options) as Promise<unknown>).then((r: unknown) => (isRecord(r) ? r.payload : r));
        },
      });
    },
  });

  // ---- embed: another artifact live in an element, and this page live in another's ------------------------------------
  // The embedding side, on this computer: the inner shell turns a link into the outer Shell's address for the artifact,
  // and this script frames that address in a closed shadow root on the page's element, with a footer, and speaks the
  // host protocol with the framed Shell (`shell_hello` in; `host_hello` and `embed_input` out; `embed_size` and
  // `embed_emit` in). On a site the page cannot frame the site's Shell: the inner shell answers a key, this script draws
  // an empty placeholder of the same size in the shadow root, and the outer Shell draws the artifact over it. This
  // script tells the inner shell what to draw (`__frame_embed_show`) and where the placeholder is, every frame it moves
  // (`__frame_embed_place`), and hears the Shell's news of it (`__frame_embed_event`). The embedded side: the inner shell
  // gives the input (`__frame_init.embed`, then `__frame_embed_input`), and this script reports the page's height and
  // passes on what it emits. Nothing starts until a page renders an embed or init says this page is embedded.

  /** The protocol's MAX_EMBED_INPUT_BYTES, MAX_EMBED_EMIT_BYTES and MAX_EMBED_HEIGHT (a test holds them equal). */
  const EMBED_INPUT_MAX = 262_144;
  const EMBED_EMIT_MAX = 65_536;
  const EMBED_SIZE_MAX = 100_000;
  /** Embeds kept running out of view (each one is a whole Shell and editor), and on a site all it draws at once. */
  const EMBED_MAX = 12;
  const EMBED_HELLO_MS = 30_000;
  /** How far outside the view an element still counts as near it. */
  const EMBED_NEAR = '400px';
  /** How long the page's look has to hold still before the embeds take its scheme. */
  const EMBED_SCHEME_MS = 400;
  /** How often the page looks whether an embed has the focus, and how long one that had it stays once it is taken away. */
  const EMBED_FOCUS_MS = 250;
  /** The narrowest a page shown inside another is laid out (client/page/shown-inside.ts), px. */
  const EMBED_MIN_LAYOUT = 200;
  const EMBED_LINGER_MS = 5_000;
  /** The tab's storage for the size each embed last had, by its link: a page that loads again starts at those. */
  const EMBED_SIZES = 'open-artifacts:embed-sizes';
  /** The frame's height before (or without) a reported one, and the range a reported one is held to, px. */
  const EMBED_HEIGHT = 480;
  const EMBED_HEIGHT_MIN = 40;
  const EMBED_HEIGHT_MAX = 20_000;
  /** The most that the margins around a part as high as the window take. */
  const AROUND_WINDOW_MAX = 100;
  /** The height for a page that takes whatever height it gets. */
  const EMBED_FILL = 'max(320px, 80vh)';
  /** The protocol's EMBED_KEY (a site's key for an embed the Shell draws) and MAX_EMBED_RECT (px). */
  const EMBED_KEY = /^[A-Za-z0-9_-]{8,64}$/;
  const EMBED_RECT_MAX = 1_000_000;
  const EMBED_KINDS: Record<string, string> = {
    page: 'Page', data: 'Dashboard', docs: 'Doc', sheets: 'Sheet', slides: 'Deck', design: 'Design',
    'design-system': 'Design system', whiteboard: 'Board', motion: 'Film',
  };
  /** The line above the element's own children when an embed is blocked. */
  const EMBED_NOTICES: Record<string, string> = {
    not_found: 'The artifact to show here was not found.',
    self: 'A page cannot show itself here.',
    nested: 'A page shown inside another cannot show an artifact itself.',
    element: 'This element cannot hold an artifact.',
    bad_call: 'The artifact to show here was not named correctly.',
    timeout: 'The artifact did not start in time.',
    unsupported: 'This kind of embed does not run here.',
    needs_allow: 'This page may not use the connector whose app shows here.',
  };
  /** What `mcp` answers a call the person did not allow. */
  const EMBED_APP_REFUSED = ['not_granted', 'consent_required', 'approval_required'];
  /** How long an app's input holds still before its tool runs again, ms. */
  const EMBED_APP_INPUT_MS = 300;
  const EMBED_NOTICE = 'The artifact cannot be shown here.';
  const EMBED_CSS = `
.box, .notice {
  --bg: #ffffff; --fg: #1f2328; --muted: #656d76; --line: rgba(31, 35, 40, 0.14); --hover: rgba(31, 35, 40, 0.06); --ring: #0969da;
  color-scheme: light; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
.box[data-scheme="dark"], .notice[data-scheme="dark"] {
  --bg: #1b1b1f; --fg: #e6e6e9; --muted: #9a9aa3; --line: rgba(255, 255, 255, 0.14); --hover: rgba(255, 255, 255, 0.08); --ring: #4c9aff;
  color-scheme: dark;
}
.box {
  display: flex; flex-direction: column; height: 100%; box-sizing: border-box; overflow: hidden;
  border: 1px solid var(--line); border-radius: 12px; background: var(--bg); color: var(--fg);
}
iframe { display: block; flex: 1 1 auto; min-height: 0; width: 100%; border: 0; background: transparent; }
.foot {
  flex: none; display: flex; align-items: center; gap: 8px; height: 44px; box-sizing: border-box;
  padding: 0 8px 0 14px; border-top: 1px solid var(--line); white-space: nowrap;
}
.kind { flex: none; color: var(--muted); }
.title { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
.open {
  flex: none; margin-left: auto; height: 28px; padding: 0 12px; border: 1px solid var(--line); border-radius: 8px;
  background: transparent; color: inherit; font: inherit; font-weight: 500; cursor: pointer;
}
.open:hover { background: var(--hover); }
.open:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.notice { margin: 0 0 8px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.missing { display: flex; align-items: center; gap: 8px; white-space: normal; }
.link { color: inherit; }
.box[data-waiting] { border-color: transparent; background: transparent; }
.box[data-away="true"] { position: absolute; visibility: hidden; left: -10000px; width: 640px; }
.box[data-overlay] { border-color: transparent; background: transparent; min-width: 160px; min-height: 120px; }
.spacer { display: block; flex: 1 1 auto; min-height: 0; width: 100%; }
.foot-space { flex: none; height: 44px; }
`;

  const embedFail = (message: string): Error & { code: string } => frameError('invalid_argument', message, null, 'EmbedError');

  /** Runs a page's listener: one that throws is logged, and the others still hear it. */
  function hear<Args extends unknown[]>(what: string, fn: (...args: Args) => unknown, ...args: Args): void {
    try {
      fn(...args);
    } catch (e) {
      console.error(`openArtifacts.embed ${what} listener threw:`, e);
    }
  }

  /** The JSON text of a value, when it has one of at most `max` bytes in UTF-8; else null. */
  function jsonText(value: unknown, max: number): string | null {
    let text: unknown;
    try {
      text = JSON.stringify(value);
    } catch {
      return null;
    }
    if (typeof text !== 'string' || text.length > max) return null;
    // A UTF-16 unit is at most three bytes in UTF-8: only a text that may be too long is counted.
    return text.length * 3 <= max || enc.encode(text).length <= max ? text : null;
  }

  // ---- embed: this page, shown in another's element

  let embedded = false;
  /** The id of the page artifact that shows this one, when its Shell says it. */
  let embedHost: string | null = null;
  const inputListeners = new Set<(input: Json | null) => void>();
  let embedInput: Json | null = null;
  /** Counts the input's changes: a listener added since hears the current input once, unless a change reached it first. */
  let embedInputGen = 0;

  function setInput(value: unknown): void {
    const text = jsonText(value === undefined ? null : value, Infinity);
    const next = text === null ? null : (JSON.parse(text) as Json);
    if (sameData(embedInput, next)) return;
    embedInput = next;
    embedInputGen++;
    for (const fn of [...inputListeners]) if (inputListeners.has(fn)) hear('onInput', fn, clone(next));
    followHeight();
  }

  /** Init said a page shows this one in an embed. */
  function startEmbedded(input: unknown, host: unknown): void {
    embedded = true;
    embedHost = typeof host === 'string' ? host : null;
    setInput(input);
    followHeight();
  }

  function onEmbedInput(input: unknown): void {
    if (embedded) setInput(input);
  }

  /** `fit(true)` or a height: report it with an input too; `fit(false)`: report none. */
  let fitting: boolean | null = null;
  let sizeFrame = 0;
  let sizeObserver: ResizeObserver | undefined;
  let sizing = false;
  let fitHeight: number | null = null;
  let measureCard = false;
  let sizeOnLoad = false;
  /** The height last reported (null: the embedder's own; `fills`: whatever it gets), undefined before the first. */
  let sizeSent: number | 'fills' | null | undefined;
  /** How much the page is higher than its frame however high that is: the margins around a part as high as the window. */
  let aroundWindow = 0;
  /** How often in a row the page has outgrown the frame it asked for, and has grown by just what its window did. */
  let outgrown = 0;
  let grewAlong = 0;
  /** The page is as high as whatever window it gets: an embed that followed such a height would grow without end. */
  let followsWindow = false;

  /**
   * While embedded with no input, or with one after `fit(true)`, the page's height (or the one it gave `fit`) goes to the
   * embed: watched on the document's root, sent once a frame at most, and only when it moved by a pixel or more. When
   * that ends after a height was sent, `null` hands the embed back its own height.
   */
  function followHeight(): void {
    const on = fitting !== false && (measureCard || (embedded && (embedInput === null || fitting === true)));
    if (on === sizing) return;
    sizing = on;
    if (on) {
      if (typeof ResizeObserver === 'function') {
        sizeObserver ||= new ResizeObserver(queueHeight);
        sizeObserver.observe(document.documentElement);
        window.addEventListener('resize', onSized);
      }
      // A part shown alone changed, or its size did (client/page/shown-part.ts).
      document.addEventListener('open-artifacts:part', queueHeight);
      if (document.readyState === 'complete') queueHeight();
      else if (!sizeOnLoad) {
        sizeOnLoad = true;
        window.addEventListener('load', queueHeight, { once: true });
      }
      return;
    }
    sizeObserver?.disconnect();
    window.removeEventListener('resize', onSized);
    document.removeEventListener('open-artifacts:part', queueHeight);
    if (typeof sizeSent === 'number' || sizeSent === 'fills') {
      sizeSent = null;
      post({ __frame_embed_size: true, height: null });
    }
  }

  function queueHeight(): void {
    if (sizing && !sizeFrame) sizeFrame = requestAnimationFrame(sendHeight);
  }

  /** `body` or a part right in it is as high as the window. */
  function hasPartOfWindow(): boolean {
    return [document.body, ...document.body.children].some((part) => {
      const { height, minHeight } = getComputedStyle(part);
      return [height, minHeight].some((value) => Math.abs(parseFloat(value) - innerHeight) <= 1);
    });
  }

  /** What is left out of the height can still be scrolled to: without a scroll bar. */
  function leaveOut(more: number): void {
    if (more === aroundWindow) return;
    aroundWindow = more;
    document.documentElement.style.scrollbarWidth = more ? 'none' : '';
  }

  /**
   * The frame is as high as the page asked for. A page with parts sized by the window is higher again, and would grow
   * without end: the margins around them no longer count, and one that grows by more has no height of its own.
   */
  function onSized(): void {
    if (!sizing || fitHeight !== null || typeof sizeSent !== 'number' || Math.abs(innerHeight - sizeSent) > 1) return;
    const more = document.documentElement.getBoundingClientRect().height - innerHeight;
    if (more <= 1 || !hasPartOfWindow()) return void (outgrown = 0);
    if (more <= AROUND_WINDOW_MAX) leaveOut(more);
    else if (++outgrown === 2) {
      followsWindow = true;
      queueHeight();
    }
  }

  function sendHeight(): void {
    sizeFrame = 0;
    if (!sizing) return;
    // Narrower than a page is laid out: its height would say nothing of it at a width it can have.
    if (embedded && document.documentElement.clientWidth < EMBED_MIN_LAYOUT) return;
    let measured = fitHeight ?? contentHeight();
    if (!Number.isFinite(measured)) return;
    if (fitHeight === null) {
      if (Math.abs(measured - innerHeight - aroundWindow) > 1) leaveOut(0);
      followsWindow ||= growsAlong(Math.ceil(measured));
      if (followsWindow) {
        if (sizeSent === 'fills') return;
        sizeSent = 'fills';
        return post({ __frame_embed_size: true, height: null, ...(embedded ? { fills: true } : {}) });
      }
      measured -= aroundWindow;
    }
    measured = Math.ceil(measured);
    const height = Math.min(EMBED_SIZE_MAX, Math.max(0, measured));
    if (typeof sizeSent === 'number' && Math.abs(height - sizeSent) < 1) return;
    sizeSent = height;
    post({ __frame_embed_size: true, height });
  }

  /** The height of what the page shows: its root's, or down to the end of a part shown alone that its root does not hold. */
  function contentHeight(): number {
    const root = document.documentElement.getBoundingClientRect();
    let { height } = root;
    for (const part of document.querySelectorAll('[data-shown-part]')) height = Math.max(height, part.getBoundingClientRect().bottom - root.top);
    return height;
  }

  let measuredIn = 0;
  let measuredLast = 0;
  /** Whether the page's height moved by just what the window's did, twice, where nothing is left out for that already. */
  function growsAlong(measured: number): boolean {
    const by = innerHeight - measuredIn;
    if (measuredIn && by && aroundWindow === 0 && measured - measuredLast === by) grewAlong++;
    measuredIn = innerHeight;
    measuredLast = measured;
    return embedded && grewAlong > 1;
  }

  // ---- embed: another artifact, shown in this page's element

  interface EmbedCall {
    /** The artifact's link; for a connector tool's app, a name for it no link has. */
    link: string;
    app: { server: string; tool: string } | null;
    editable: boolean;
    theme: 'light' | 'dark' | null;
    input: Json | null;
    inputText: string;
  }
  /** What the inner shell answers for a link: the frame's address, its origin, and the address Open opens. */
  interface EmbedTarget {
    type: string;
    title: string;
    url: string;
    origin: string;
    open: string;
  }
  interface Embed {
    el: Element | null;
    root: ShadowRoot | null;
    status: PageEmbedStatus;
    reason: string | undefined;
    cause: PageEmbedState['cause'];
    /** Counts calls and removal: an answer for an older one is dropped. */
    gen: number;
    removed: boolean;
    /** What the page last asked for, as it gave it (a function is asked again each time the embed starts). */
    asked: unknown;
    /** The page's last call, and the one whose artifact the frame shows (a lookup for another may be under way). */
    call: EmbedCall | null;
    shown: EmbedCall | null;
    target: EmbedTarget | null;
    /** The connector tool's app it shows, when it is one. */
    app: RunningApp | null;
    frame: HTMLIFrameElement | null;
    /** The frame's box with its footer; on a site, the placeholder the Shell draws the artifact over. */
    box: HTMLElement | null;
    /** On a site: the inner shell's key for the embed the Shell draws, and the placeholder's stand-in for the frame. */
    key: string | null;
    spacer: HTMLElement | null;
    /** On a site: the show (scheme and input) and the place last sent for the key, as text, so only a change goes. */
    sentShow: string;
    sentPlace: string;
    scheme: 'light' | 'dark';
    /** The height the embedded page reported, px; null: none, or (`fills`) it takes whatever height it gets. */
    height: number | null;
    fills: boolean;
    /** The element is in view or near it. Where the browser cannot say, it always is. */
    near: boolean;
    /** Not running, its place kept: it starts when it comes near the view. */
    waiting: boolean;
    /** The person had the focus in its frame. */
    used: boolean;
    /** While the embedded artifact says the part asked for is not there: the line shown in its place. */
    missing: { line: HTMLElement; slot: HTMLElement } | null;
    timer: ReturnType<typeof setTimeout> | null;
    watch: IntersectionObserver | null;
    statusFns: Set<(state: PageEmbedState) => void>;
    messageFns: Set<(data: Json) => void>;
  }

  /** Each element's shadow root (kept for the next render on it) and the embed it shows now. */
  const embedRoots = new WeakMap<Element, { root: ShadowRoot; embed: Embed | null }>();
  /** Every embed the page has now, by its element. */
  const pageEmbeds = new Map<Element, Embed>();
  /** Those running (being looked up, loading or live), the ones that crossed the edge of the view last at the end. */
  const embedSlots = new Set<Embed>();
  /** The embeds that show a frame: the only windows this page hears embed messages from. */
  const embedFrames = new Set<Embed>();
  let embedListening = false;
  /** On a site, the embeds the Shell draws over this page, by key: the only ones its events reach. */
  const overlayEmbeds = new Map<string, Embed>();
  /** The animation frame that places them next (0: none asked). */
  let placing = 0;

  const isPlain = (value: unknown): value is Record<string, unknown> => isRecord(value) && !Array.isArray(value);

  /** A page's call, checked: what to show and how, else why not (`bad_call`, or `unsupported` for another tool). */
  function embedCallOf(raw: unknown): EmbedCall | 'bad_call' | 'unsupported' {
    if (!isPlain(raw)) return 'bad_call';
    let slug = raw.slug;
    let input = raw.input;
    let app: EmbedCall['app'] = null;
    if (raw.tool !== undefined && raw.tool !== null && raw.tool !== 'render_artifact') {
      // A tool of a connector: its app.
      const { server, tool } = raw;
      if (typeof server !== 'string' || !server || typeof tool !== 'string' || !tool) return 'unsupported';
      if (input !== undefined && !isPlain(input)) return 'bad_call';
      app = { server, tool };
      slug = `app ${server} ${tool}`;
    } else if (raw.tool === 'render_artifact') {
      // The tool-call form a page made elsewhere may use: the artifact (and its input) are the tool's input.
      if (!isPlain(raw.input)) return 'bad_call';
      slug = raw.input.slug;
      input = raw.input.input;
    }
    if (typeof slug !== 'string') return 'bad_call';
    const link = slug.trim();
    if (!link || link.length > 4096) return 'bad_call';
    if (raw.editable !== undefined && typeof raw.editable !== 'boolean') return 'bad_call';
    const inputText = jsonText(input === undefined ? null : input, EMBED_INPUT_MAX);
    if (inputText === null) return 'bad_call';
    return {
      link,
      app,
      editable: raw.editable !== false,
      theme: raw.theme === 'light' || raw.theme === 'dark' ? raw.theme : null,
      input: JSON.parse(inputText) as Json | null,
      inputText,
    };
  }

  /** The inner shell's answer to `embed.resolve`, checked; null when it is not one. */
  function embedTargetOf(answer: unknown): EmbedTarget | null {
    if (!isPlain(answer) || typeof answer.url !== 'string') return null;
    let url: URL;
    try {
      url = new URL(answer.url);
    } catch {
      return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    let open = `${url.origin}${url.pathname}${url.hash}`;
    try {
      if (typeof answer.open === 'string' && /^https?:$/.test(new URL(answer.open).protocol)) open = answer.open;
    } catch {
      // the frame's own address, without its parameters
    }
    return {
      type: typeof answer.type === 'string' ? answer.type : '',
      title: typeof answer.title === 'string' ? answer.title.trim() : '',
      url: url.href,
      origin: url.origin,
      open,
    };
  }

  /** On a site, the inner shell's answer: the key of an embed the Shell draws over the page; null when it is not one. */
  const overlayKeyOf = (answer: unknown): string | null =>
    isPlain(answer) && typeof answer.overlay === 'string' && EMBED_KEY.test(answer.overlay) ? answer.overlay : null;

  const kindOf = (type: string): string => (Object.hasOwn(EMBED_KINDS, type) ? EMBED_KINDS[type]! : 'Artifact');

  /** A computed colour as `[r, g, b, alpha]` from 0 to 1 (a lightness as grey for lab and oklab colours); null when unread. */
  function colourOf(text: unknown): number[] | null {
    if (typeof text !== 'string') return null;
    const t = text.trim().toLowerCase();
    if (t === 'transparent') return [0, 0, 0, 0];
    const m = /^([a-z]+)\((.*)\)$/.exec(t);
    if (!m) return null;
    let fn = m[1]!;
    let body = m[2]!;
    if (fn === 'color') {
      const srgb = /^srgb\s+(.*)$/.exec(body);
      if (!srgb) return null;
      fn = 'srgb';
      body = srgb[1]!;
    }
    const [main = '', alpha] = body.split('/');
    const parts = main.split(/[\s,]+/).filter(Boolean);
    const amount = (part: string | undefined, scale: number): number => (!part ? NaN : part.endsWith('%') ? parseFloat(part) / 100 : parseFloat(part) / scale);
    const a = alpha !== undefined ? amount(alpha.trim(), 1) : parts.length === 4 ? amount(parts[3], 1) : 1;
    let rgb: number[];
    if (fn === 'rgb' || fn === 'rgba') rgb = parts.slice(0, 3).map((p) => amount(p, 255));
    else if (fn === 'srgb') rgb = parts.slice(0, 3).map((p) => amount(p, 1));
    else if (fn === 'oklch' || fn === 'oklab' || fn === 'lab' || fn === 'lch') {
      const l = amount(parts[0], fn.startsWith('ok') ? 1 : 100);
      rgb = [l, l, l];
    } else return null;
    if (rgb.length !== 3 || !rgb.every(Number.isFinite) || !Number.isFinite(a)) return null;
    return [...rgb, a].map((v) => Math.min(1, Math.max(0, v)));
  }

  /** The scheme behind an element: its first painted background upward (with what shows through it), else the viewer's. */
  function schemeBehind(start: Element): 'light' | 'dark' {
    const viewer = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    const layers: number[][] = [];
    try {
      for (let node: Element | null = start; node; node = node.parentElement) {
        const c = colourOf(getComputedStyle(node).backgroundColor);
        if (!c || c[3]! <= 0) continue;
        layers.push(c);
        if (c[3]! >= 1) break;
      }
    } catch {
      // an element whose style cannot be read
    }
    if (!layers.length) return viewer;
    let [r, g, b] = layers[layers.length - 1]![3]! >= 1 ? layers.pop()! : viewer === 'dark' ? [0.07, 0.07, 0.07] : [1, 1, 1];
    for (let i = layers.length - 1; i >= 0; i--) {
      const [lr, lg, lb, la] = layers[i]!;
      r = lr! * la! + r! * (1 - la!);
      g = lg! * la! + g! * (1 - la!);
      b = lb! * la! + b! * (1 - la!);
    }
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 0.5 ? 'dark' : 'light';
  }

  const schemeOf = (e: Embed): 'light' | 'dark' => e.call?.theme ?? (e.el ? schemeBehind(e.el) : 'light');

  function embedNode<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const stateOf = (e: Embed): PageEmbedState =>
    Object.freeze({ status: e.status, ...(e.reason === undefined ? {} : { reason: e.reason }), ...(e.cause === undefined ? {} : { cause: e.cause }) });

  function setStatus(e: Embed, status: PageEmbedStatus, reason?: string, cause?: PageEmbedState['cause']): void {
    if (e.status === status && e.reason === reason && e.cause === cause) return;
    e.status = status;
    e.reason = reason;
    e.cause = cause;
    const state = stateOf(e);
    for (const fn of [...e.statusFns]) if (e.statusFns.has(fn)) hear('onStatus', fn, state);
  }

  /** The element's own children again, under a line that says why when the embed is blocked, or `link` when it has none. */
  function showChildren(e: Embed, notice: string | undefined, link: HTMLElement | null): void {
    if (!e.root) return;
    const nodes: Node[] = notice !== undefined || link ? [embedNode('style', undefined, EMBED_CSS)] : [];
    if (notice !== undefined) {
      const line = embedNode('div', 'notice', notice);
      line.setAttribute('data-scheme', e.scheme);
      nodes.push(line);
    }
    nodes.push(document.createElement('slot'));
    if (link) nodes.push(link);
    e.root.replaceChildren(...nodes);
  }

  const hasNoWords = (e: Embed): boolean => !e.el?.firstElementChild && !e.el?.textContent?.trim();

  /** For an element with no words of its own: a link to the artifact, where its address is known. */
  function linkToArtifact(e: Embed): HTMLElement | null {
    const href = e.target?.open ?? e.call?.link ?? '';
    if (!hasNoWords(e) || !/^https?:\/\//i.test(href)) return null;
    const link = embedNode('a', 'link', `Open ${e.el?.getAttribute('title') || e.target?.title || 'artifact'}`);
    link.setAttribute('href', href);
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noreferrer');
    // In a closed shadow root the page's link handling does not see it: the shell opens it, as for the footer's Open.
    link.addEventListener('click', (ev) => {
      ev.preventDefault();
      openInTab(href);
    });
    return link;
  }
  const openInTab = (url: string): void => void post({ __frame_nav: true, url, rawHref: url, newTab: true }, true);

  const heightOf = (e: Embed): string => {
    if (e.fills) return EMBED_FILL;
    return `${e.height === null ? EMBED_HEIGHT : Math.min(EMBED_HEIGHT_MAX, Math.max(EMBED_HEIGHT_MIN, e.height))}px`;
  };

  type LastSize = Pick<Embed, 'height' | 'fills'>;
  /** The size each embed of this tab last had, by its link (read once, when one is first asked for). */
  let lastSizes: Record<string, LastSize> | null = null;
  function sizesKnown(): Record<string, LastSize> {
    if (lastSizes) return lastSizes;
    lastSizes = {};
    try {
      const kept: unknown = JSON.parse(sessionStorage.getItem(EMBED_SIZES) ?? '{}');
      if (isPlain(kept)) {
        for (const [link, size] of Object.entries(kept)) {
          if (isPlain(size) && (size.height === null || Number.isFinite(size.height))) lastSizes[link] = { height: size.height as number | null, fills: size.fills === true };
        }
      }
    } catch {
      // no storage here, or it holds something else
    }
    return lastSizes;
  }

  /** The embedded page said its size: the embed takes it, and the next load of this page starts at it. */
  function resize(e: Embed, size: LastSize): void {
    e.height = size.height;
    e.fills = size.fills;
    const sized = e.frame ?? e.spacer;
    if (sized) sized.style.height = heightOf(e);
    if (e.shown) {
      sizesKnown()[e.shown.link] = size;
      try {
        sessionStorage.setItem(EMBED_SIZES, JSON.stringify(lastSizes));
      } catch {
        // no storage here, or it is full
      }
    }
    e.el?.dispatchEvent(new Event('load'));
  }

  function drawFrame(e: Embed, target: EmbedTarget): void {
    const kind = kindOf(target.type);
    const frame = embedNode('iframe');
    frame.setAttribute('title', target.title || kind);
    frame.setAttribute('loading', 'lazy');
    frame.setAttribute('src', target.url);
    drawBox(e, frame, embedNode('span', 'kind', kind), embedNode('span', 'title', target.title), openButton(e));
  }

  /** A connector tool's app: its document, in a frame without an origin. */
  function drawApp(e: Embed, server: string, html: string): HTMLIFrameElement {
    const frame = embedNode('iframe');
    frame.setAttribute('title', e.el?.getAttribute('title') || server);
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.setAttribute('srcdoc', html);
    drawBox(e, frame, embedNode('span', 'kind', 'App'), embedNode('span', 'title', server));
    return frame;
  }

  /** The frame, over a footer of these. */
  function drawBox(e: Embed, frame: HTMLIFrameElement, ...footer: HTMLElement[]): void {
    const box = embedNode('div', 'box');
    box.setAttribute('data-scheme', e.scheme);
    // The page's comment mode reaches it by this name (the frame takes no clicks while the person comments).
    frame.setAttribute('part', 'artifact-frame');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.style.height = heightOf(e);
    const foot = embedNode('div', 'foot');
    foot.append(...footer);
    box.append(frame, foot);
    e.root!.replaceChildren(embedNode('style', undefined, EMBED_CSS), box);
    e.box = box;
    e.frame = frame;
    embedFrames.add(e);
    if (!embedListening) {
      embedListening = true;
      window.addEventListener('message', onEmbedMessage);
      focusTimer = setInterval(noteFocus, EMBED_FOCUS_MS);
    }
  }

  /**
   * On a site: an empty box the size the framed one would have (its border, the frame's height, the footer's), at
   * least 160 by 120 px, for the Shell to draw the artifact over; and the first show for the key.
   */
  function drawPlaceholder(e: Embed, key: string): void {
    const box = embedNode('div', 'box');
    box.setAttribute('data-overlay', '');
    box.setAttribute('data-scheme', e.scheme);
    const spacer = embedNode('div', 'spacer');
    spacer.style.height = heightOf(e);
    box.append(spacer, embedNode('div', 'foot-space'));
    e.root!.replaceChildren(embedNode('style', undefined, EMBED_CSS), box);
    e.box = box;
    e.spacer = spacer;
    e.key = key;
    overlayEmbeds.set(key, e);
    showOverlay(e);
    if (!placing) placing = requestAnimationFrame(placeOverlays);
  }

  const toInner = (message: FrameEmbedToShell): void => post(message);

  /** What the Shell draws the key with: the scheme and the input, sent when either changed. */
  function showOverlay(e: Embed): void {
    if (!e.key || !e.shown) return;
    const text = `${e.scheme}\n${e.shown.inputText}`;
    if (text === e.sentShow) return;
    e.sentShow = text;
    toInner({ __frame_embed_show: true, key: e.key, scheme: e.scheme, input: e.shown.input });
  }

  /** On a site: the Shell stops drawing the embed, and its key is forgotten. Its placeholder stays until redrawn. */
  function dropOverlay(e: Embed): void {
    if (!e.key) return;
    stopHelloWait(e);
    if (overlayEmbeds.get(e.key) === e) overlayEmbeds.delete(e.key);
    toInner({ __frame_embed_drop: true, key: e.key });
    e.key = null;
    e.sentShow = '';
    e.sentPlace = '';
  }

  /** A length as sent: to a quarter pixel (so a change below that is none), within what the protocol carries. */
  const quarter = (v: number): number => Math.max(-EMBED_RECT_MAX, Math.min(EMBED_RECT_MAX, Math.round(v * 4) / 4));

  /** The flat tree's parent: a slot an element is shown in, else its parent, else the host of its shadow root. */
  function flatParent(node: Element): Element | null {
    if (node.assignedSlot) return node.assignedSlot;
    if (node.parentElement) return node.parentElement;
    const root = node.parentNode as (ParentNode & { host?: Element }) | null;
    return root && root.host ? root.host : null;
  }

  /**
   * Whether an element's own overflow can clip what is in it: not the root's (that is the viewport's), nor the body's
   * when it went to the viewport (the root's overflow is `visible`).
   */
  function boxesOwnOverflow(node: Element): boolean {
    if (node === document.documentElement) return false;
    return node !== document.body || getComputedStyle(document.documentElement).overflow !== 'visible';
  }

  /** The viewport, less its scroll bars (a page in quirks mode measures its root otherwise). */
  function viewportSize(): [number, number] {
    const root = document.documentElement;
    return document.compatMode === 'CSS1Compat' && root ? [root.clientWidth, root.clientHeight] : [innerWidth, innerHeight];
  }

  /**
   * The part of the placeholder that shows: its box within every ancestor that clips its overflow (their padding boxes,
   * up through shadow roots, until a fixed box, which they do not clip) and within the viewport; null when none does.
   */
  function shownPart(box: HTMLElement, r: DOMRect): { x: number; y: number; width: number; height: number } | null {
    if (typeof box.checkVisibility === 'function' && !box.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
    let left = r.left;
    let top = r.top;
    let right = r.right;
    let bottom = r.bottom;
    for (let node = flatParent(box); node && node !== document.documentElement; node = flatParent(node)) {
      const style = getComputedStyle(node);
      const clipsX = style.overflowX !== 'visible';
      const clipsY = style.overflowY !== 'visible';
      if ((clipsX || clipsY) && boxesOwnOverflow(node)) {
        const at = node.getBoundingClientRect();
        const x = at.left + node.clientLeft;
        const y = at.top + node.clientTop;
        if (clipsX) {
          left = Math.max(left, x);
          right = Math.min(right, x + node.clientWidth);
        }
        if (clipsY) {
          top = Math.max(top, y);
          bottom = Math.min(bottom, y + node.clientHeight);
        }
      }
      if (style.position === 'fixed') break;
    }
    const [width, height] = viewportSize();
    left = Math.max(left, 0);
    top = Math.max(top, 0);
    right = Math.min(right, width);
    bottom = Math.min(bottom, height);
    if (right - left <= 0 || bottom - top <= 0) return null;
    return { x: quarter(left), y: quarter(top), width: quarter(right - left), height: quarter(bottom - top) };
  }

  /**
   * Each frame while the Shell draws embeds over this page: where each placeholder is, the part of it that shows, and
   * whether the page is in comment mode (the embed then takes no pointer), sent when any of it changed.
   */
  function placeOverlays(): void {
    placing = 0;
    if (!overlayEmbeds.size) return;
    for (const e of overlayEmbeds.values()) {
      if (!e.box || !e.key) continue;
      const r = e.box.getBoundingClientRect();
      const rect = { x: quarter(r.left), y: quarter(r.top), width: quarter(r.width), height: quarter(r.height) };
      const clip = shownPart(e.box, r);
      const inert = commentsMode;
      const text = JSON.stringify([rect, clip, inert]);
      if (text === e.sentPlace) continue;
      e.sentPlace = text;
      toInner({ __frame_embed_place: true, key: e.key, rect, clip, inert });
    }
    placing = requestAnimationFrame(placeOverlays);
  }

  /** Whether `node` can scroll further by `d` along one axis. */
  const scrollsOn = (overflow: string, size: number, client: number, at: number, d: number): boolean =>
    d !== 0 && /^(auto|scroll|overlay)$/.test(overflow) && size > client && (d > 0 ? at + client < size - 0.5 : at > 0);

  /**
   * A wheel or touch scroll over an embed the Shell draws goes to the Shell, not to this page: the page scrolls by it
   * here, in the element's nearest ancestor that can scroll that way, else the document.
   */
  function scrollFor(e: Embed, dx: number, dy: number): void {
    let target: Element | null = null;
    for (let node = e.el; node && node !== document.documentElement; node = flatParent(node)) {
      if (!boxesOwnOverflow(node)) continue;
      const style = getComputedStyle(node);
      if (scrollsOn(style.overflowY, node.scrollHeight, node.clientHeight, node.scrollTop, dy) || scrollsOn(style.overflowX, node.scrollWidth, node.clientWidth, node.scrollLeft, dx)) {
        target = node;
        break;
      }
    }
    target ??= document.scrollingElement;
    const by: ScrollToOptions = { left: dx, top: dy, behavior: 'instant' };
    if (target && typeof target.scrollBy === 'function') target.scrollBy(by);
    else window.scrollBy(by);
  }

  /** The Shell's news of an embed it draws over this page, through the inner shell. */
  function onOverlayEvent(d: Record<string, unknown>): void {
    const e = typeof d.key === 'string' ? overlayEmbeds.get(d.key) : undefined;
    if (!e) return;
    if (d.event === 'hello') {
      // Each load of the embedded Shell says hello; the Shell gives it the theme and the input itself.
      stopHelloWait(e);
      showPart(e, true);
      setStatus(e, 'live');
    } else if (d.event === 'part') {
      if (typeof d.found === 'boolean') showPart(e, d.found);
    } else if (d.event === 'size') {
      if (d.height !== null && (typeof d.height !== 'number' || !Number.isFinite(d.height))) return;
      resize(e, { height: d.height, fills: d.fills === true });
    } else if (d.event === 'emit') {
      const text = jsonText(d.data, Infinity);
      if (text === null) return;
      for (const fn of [...e.messageFns]) if (e.messageFns.has(fn)) hear('onMessage', fn, JSON.parse(text) as Json);
    } else if (d.event === 'refused') {
      settle(e, 'blocked', typeof d.reason === 'string' && d.reason ? d.reason : 'upstream_error');
    } else if (d.event === 'scroll') {
      if (typeof d.dx === 'number' && typeof d.dy === 'number' && Number.isFinite(d.dx) && Number.isFinite(d.dy)) scrollFor(e, d.dx, d.dy);
    }
  }

  function stopHelloWait(e: Embed): void {
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
    e.watch?.disconnect();
    e.watch = null;
  }

  /**
   * The frame's Shell has 30 seconds to say hello, counted from when the frame (or on a site the placeholder) comes into
   * view: it loads only then.
   */
  function awaitHello(e: Embed): void {
    stopHelloWait(e);
    const gen = e.gen;
    const start = (): void => {
      e.timer = setTimeout(() => {
        e.timer = null;
        if (e.gen === gen && e.status === 'loading') settle(e, 'blocked', 'timeout');
      }, EMBED_HELLO_MS);
    };
    const watched = e.frame ?? e.box;
    if (typeof IntersectionObserver !== 'function' || !watched) return start();
    const watch = new IntersectionObserver((entries) => {
      if (e.watch !== watch || !entries.some((entry) => entry.isIntersecting)) return;
      watch.disconnect();
      e.watch = null;
      start();
    });
    e.watch = watch;
    watch.observe(watched);
  }

  function dropFrame(e: Embed): void {
    stopHelloWait(e);
    e.app?.close();
    e.app = null;
    if (e.used && e.frame) linger(e.frame);
    e.used = false;
    e.frame = null;
    e.box = null;
    e.spacer = null;
    e.missing = null;
    embedFrames.delete(e);
    if (!embedFrames.size && embedListening) {
      embedListening = false;
      window.removeEventListener('message', onEmbedMessage);
      clearInterval(focusTimer);
    }
  }

  // The focus: an embed the person wrote in may still be saving when the page takes it away.

  let focusTimer: ReturnType<typeof setInterval> | undefined;
  /** Focus that goes from one frame straight to another tells this page nothing, so it is looked at every so often. */
  function noteFocus(): void {
    for (const e of embedFrames) if (e.frame && e.root?.activeElement === e.frame && !e.el?.closest('[inert]')) e.used = true;
  }

  /** Takes the focus out of a frame; false when it has it still, or a listener took the frame away meanwhile. */
  function takeFocusFrom(frame: HTMLIFrameElement): boolean {
    const root = frame.getRootNode();
    if (!(root instanceof ShadowRoot) || root.activeElement !== frame) return frame.isConnected;
    frame.blur();
    return frame.isConnected && root.activeElement !== frame;
  }

  /**
   * Keeps a frame that is being taken away running for a moment, out of sight and out of reach, so that what the person
   * did there last can be saved. Only where the browser can move a frame without loading it again, and never one that
   * keeps the focus: that one goes at once.
   */
  function linger(frame: HTMLIFrameElement): void {
    if (!frame.isConnected) return;
    const { offsetWidth, offsetHeight } = frame;
    const aside = embedNode('div');
    // Not in every browser, nor in every version of the DOM's types.
    const root: ShadowRoot & { moveBefore?(node: Node, before: Node | null): void } = aside.attachShadow({ mode: 'closed' });
    if (!root.moveBefore || !takeFocusFrom(frame)) return;
    aside.inert = true;
    aside.style.cssText = `all: initial; position: fixed; inset: 0 auto auto 0; width: ${offsetWidth}px; height: ${offsetHeight}px; opacity: 0; pointer-events: none;`;
    document.documentElement.append(aside);
    root.moveBefore(frame, null);
    const until = Date.now() + EMBED_LINGER_MS;
    const timer = setInterval(() => {
      if (Date.now() < until && root.activeElement !== frame && root.fullscreenElement === null) return;
      clearInterval(timer);
      aside.remove();
    }, 100);
  }

  // Which embeds run: all near the view, and the last ones that left it.

  let nearWatch: IntersectionObserver | null = null;
  /** Watches the element against the view; with nothing to watch with, the embed counts as near it. */
  function watchNear(e: Embed, el: Element): void {
    if (typeof IntersectionObserver !== 'function') {
      e.near = true;
      return;
    }
    // `scrollMargin` is not in every browser, nor in every version of the DOM's types.
    const options: IntersectionObserverInit & { scrollMargin: string } = { root: document, rootMargin: EMBED_NEAR, scrollMargin: EMBED_NEAR };
    nearWatch ??= new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const seen = pageEmbeds.get(target);
        if (!seen) continue;
        seen.near = isIntersecting;
        if (embedSlots.delete(seen)) embedSlots.add(seen);
      }
      tendEmbeds();
    }, options);
    nearWatch.observe(el);
  }

  /** The running embeds out of view, the one that left it first in front. */
  const embedsAway = (): Embed[] => [...embedSlots].filter((e) => !e.near);

  /** Starts the embeds that wait near the view, and has the ones longest out of it wait, all but the last twelve. */
  function tendEmbeds(): void {
    for (const e of pageEmbeds.values()) if (e.waiting && e.near) void applyEmbed(e, e.asked);
    for (const e of embedsAway().slice(0, -EMBED_MAX)) wait(e);
  }

  /** The embed does not run now: the element keeps its size, with its own children, until it comes near the view. */
  function wait(e: Embed): void {
    e.gen++;
    dropFrame(e);
    dropOverlay(e);
    embedSlots.delete(e);
    const box = embedNode('div', 'box');
    box.setAttribute('data-waiting', '');
    const space = embedNode('div', 'spacer');
    space.style.height = heightOf(e);
    const link = linkToArtifact(e);
    space.append(document.createElement('slot'), ...(link ? [link] : []));
    box.append(space, embedNode('div', 'foot-space'));
    e.root!.replaceChildren(embedNode('style', undefined, EMBED_CSS), box);
    e.target = null;
    e.shown = null;
    e.box = box;
    e.waiting = true;
    setStatus(e, 'fallback', 'over_cap');
  }

  // What the page as a whole tells its embeds.

  /** When the page's look last changed. */
  let lookChangedAt = 0;
  let lookPending = false;
  /** The embeds whose scheme follows the page look again once its look has held still. */
  function followLook(): void {
    const wait = lookChangedAt + EMBED_SCHEME_MS - Date.now();
    lookPending = wait > 0;
    if (lookPending) return void setTimeout(followLook, wait);
    for (const e of pageEmbeds.values()) if (e.shown && !e.shown.theme) takeScheme(e);
  }
  /** A page switches its look by any attribute of its root or body: a class, a theme's name, a style. */
  function watchLook(): void {
    const changed = (): void => {
      lookChangedAt = Date.now();
      if (!lookPending) followLook();
    };
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', changed);
    if (typeof MutationObserver !== 'function') return;
    const attributes = new MutationObserver(changed);
    attributes.observe(document.documentElement, { attributes: true });
    attributes.observe(document.body, { attributes: true });
  }

  let watchingPage = false;
  function followPage(): void {
    if (watchingPage) return;
    watchingPage = true;
    watchLook();
    window.addEventListener('blur', () => setTimeout(noteFocus));
    window.addEventListener('pointerdown', noteFocus, true);
    // Back on the network: what could not be found or started without it is tried again.
    window.addEventListener('online', () => {
      for (const e of pageEmbeds.values()) {
        if (e.status === 'blocked' && (e.reason === 'timeout' || e.reason === 'upstream_error')) void applyEmbed(e, e.asked);
      }
    });
    document.addEventListener('securitypolicyviolation', (ev) => {
      if (ev.disposition !== 'enforce' || ev.effectiveDirective !== 'frame-src') return;
      for (const e of embedFrames) {
        if (e.status === 'loading' && e.target && isAddressOf(ev.blockedURI, e.target.origin)) settle(e, 'fallback', 'unsupported', 'csp');
      }
    });
  }

  /** Whether a blocked address the browser reports is of `origin`: it may name no more than the scheme (`https`). */
  function isAddressOf(blocked: string, origin: string): boolean {
    if (`${blocked}:` === new URL(origin).protocol) return true;
    try {
      return new URL(blocked).origin === origin;
    } catch {
      return false;
    }
  }

  function takeScheme(e: Embed): void {
    const scheme = schemeOf(e);
    if (scheme === e.scheme) return;
    e.scheme = scheme;
    e.box?.setAttribute('data-scheme', scheme);
    e.missing?.line.setAttribute('data-scheme', scheme);
    if ((e.status === 'live' || e.missing) && e.target) sayHello(e);
    e.app?.schemeChanged();
    showOverlay(e);
  }

  /**
   * The embedded artifact's word on the part asked for. While it is missing, a line and Open stand in for the frame,
   * which stays loaded out of sight so it can say the part is back.
   */
  function showPart(e: Embed, found: boolean): void {
    if (!e.root || !e.box || found === !e.missing) return;
    if (found) {
      e.missing!.line.remove();
      e.missing!.slot.remove();
      e.missing = null;
      e.box.setAttribute('data-away', 'false');
      setStatus(e, 'live');
      return;
    }
    const line = embedNode('div', 'notice missing', 'This part can\u2019t be found.');
    line.setAttribute('data-scheme', e.scheme);
    line.append(openButton(e));
    e.missing = { line, slot: document.createElement('slot') };
    e.box.setAttribute('data-away', 'true');
    e.root.append(line, e.missing.slot);
    setStatus(e, 'blocked', 'part_missing');
  }

  /** Opens the embedded artifact in a new tab. In a closed shadow root the page's link handling does not see it. */
  function openButton(e: Embed): HTMLElement {
    const name = e.target?.title || (e.target ? kindOf(e.target.type) : 'the artifact');
    const open = embedNode('button', 'open', 'Open');
    open.setAttribute('type', 'button');
    open.setAttribute('aria-label', `Open ${name} in a new tab`);
    open.addEventListener('click', () => {
      if (e.key) return void post({ __frame_embed_open: true, key: e.key } satisfies FrameEmbedToShell, true);
      if (e.target) post({ __frame_nav: true, url: e.target.open, rawHref: e.target.open, newTab: true }, true);
    });
    return open;
  }

  /** The embed does not run: its frame (or the Shell's drawing) goes, its slot is free, and the element's children show. */
  function settle(e: Embed, status: 'blocked' | 'fallback', reason: string, cause?: PageEmbedState['cause']): void {
    dropFrame(e);
    dropOverlay(e);
    embedSlots.delete(e);
    e.waiting = false;
    e.scheme = schemeOf(e);
    const notice = Object.hasOwn(EMBED_NOTICES, reason) ? EMBED_NOTICES[reason] : EMBED_NOTICE;
    const missingApp = e.call?.app && status === 'fallback' && hasNoWords(e) ? `${e.el?.getAttribute('title') || e.call.app.server} can\u2019t be shown here.` : undefined;
    showChildren(e, status === 'blocked' ? notice : missingApp, status === 'fallback' || reason === 'timeout' ? linkToArtifact(e) : null);
    e.target = null;
    e.shown = null;
    setStatus(e, status, reason, cause);
  }

  /** To the framed Shell, at the frame's origin only, under both envelope keys. */
  function toEmbed(e: Embed, message: Record<string, unknown> & { openArtifacts: string }): void {
    const win = e.frame?.contentWindow;
    if (!win || !e.target) return;
    try {
      win.postMessage({ ...message, openArtifact: message.openArtifacts }, e.target.origin);
    } catch {
      // the frame went away
    }
  }
  const sayHello = (e: Embed): void => toEmbed(e, { openArtifacts: 'host_hello', protocol: 1, caps: {}, theme: { scheme: e.scheme } });
  const sendInput = (e: Embed): void => toEmbed(e, { openArtifacts: 'embed_input', input: e.shown ? e.shown.input : null });

  function onEmbedMessage(ev: MessageEvent<unknown>): void {
    if (!ev.source) return;
    for (const e of embedFrames) {
      if (!e.frame || !e.target || ev.source !== e.frame.contentWindow) continue;
      if (ev.origin !== e.target.origin) return;
      const d = ev.data;
      if (!isRecord(d)) return;
      const kind = typeof d.openArtifacts === 'string' ? d.openArtifacts : d.openArtifact;
      if (kind === 'shell_hello') {
        // Each load of the Shell says hello: it hears the theme and the input again.
        stopHelloWait(e);
        sayHello(e);
        sendInput(e);
        showPart(e, true);
        setStatus(e, 'live');
      } else if (kind === 'embed_part') {
        if (typeof d.found === 'boolean') showPart(e, d.found);
      } else if (kind === 'embed_size') {
        if (d.height !== null && (typeof d.height !== 'number' || !Number.isFinite(d.height))) return;
        resize(e, { height: d.height, fills: d.fills === true });
      } else if (kind === 'embed_emit') {
        const text = jsonText(d.data, Infinity);
        if (text === null) return;
        for (const fn of [...e.messageFns]) if (e.messageFns.has(fn)) hear('onMessage', fn, JSON.parse(text) as Json);
      }
      return;
    }
  }

  /** `render` and `update`: checks the call, then shows the artifact, or passes on a new theme or input to the one shown. */
  async function applyEmbed(e: Embed, asked: unknown): Promise<void> {
    if (e.removed || !e.root) return;
    const gen = ++e.gen;
    e.asked = asked;
    e.waiting = false;
    let raw = asked;
    if (typeof asked === 'function') {
      try {
        raw = await (asked as () => unknown)();
      } catch (error) {
        console.error('openArtifacts.embed: the function that gives the call threw:', error);
        raw = null;
      }
      if (gen !== e.gen) return;
    }
    const next = embedCallOf(raw);
    if (typeof next === 'string') {
      e.call = null;
      return settle(e, 'blocked', next);
    }
    const shown = e.shown;
    e.call = next;
    if (e.app && shown?.link === next.link) {
      const same = shown.inputText === next.inputText;
      if (same) e.shown = next;
      takeScheme(e);
      if (same) return;
      // The tool runs again for another input, once the page is done changing it.
      await new Promise((done) => setTimeout(done, EMBED_APP_INPUT_MS));
      return gen === e.gen ? startApp(e, next, gen) : undefined;
    }
    if ((e.target || e.key) && shown && shown.link === next.link && shown.editable === next.editable) {
      // The artifact the frame shows (a lookup for another one, if any, is dropped). A Shell still loading hears the
      // theme and the input with its hello.
      e.shown = next;
      takeScheme(e);
      // On a site the Shell keeps the newest and gives it to the embedded Shell with each hello.
      if (e.key) showOverlay(e);
      else if (shown.inputText !== next.inputText && (e.status === 'live' || e.missing)) sendInput(e);
      return;
    }
    await whenInit();
    if (gen !== e.gen) return;
    if (embedded) return settle(e, 'blocked', 'nested');
    if (shown?.link !== next.link) {
      const { height, fills } = sizesKnown()[next.link] ?? { height: null, fills: false };
      e.height = height;
      e.fills = fills;
    }
    if (!embedSlots.has(e)) {
      if (!e.near && embedsAway().length >= EMBED_MAX) return wait(e);
      embedSlots.add(e);
    }
    // On a site the Shell stops drawing the artifact shown now; its empty placeholder keeps the place meanwhile.
    dropOverlay(e);
    if (next.app) return startApp(e, next, gen);
    // Nothing shows while the link is looked up (an artifact already shown stays until the next one is found).
    if (!e.box) e.root.replaceChildren();
    let answer: unknown;
    try {
      answer = await call<unknown>('embed', 'resolve', { link: next.link, editable: next.editable }, 'EmbedError');
    } catch (error) {
      if (gen !== e.gen) return;
      const code = isRecord(error) && typeof error.code === 'string' && error.code ? error.code : 'upstream_error';
      if (code === 'unsupported' || code === 'snapshot') return settle(e, 'fallback', code);
      if (code === 'too_many') {
        // A site draws only so many at once: one out of view gives its place to one that is near it.
        const away = embedsAway().find((other) => other.key);
        if (!e.near || !away) return wait(e);
        wait(away);
        return applyEmbed(e, asked);
      }
      return settle(e, 'blocked', code === 'invalid_argument' ? 'bad_call' : code);
    }
    const key = overlayKeyOf(answer);
    if (gen !== e.gen) {
      // Looked up for a call that is no longer the page's: the inner shell lets the key go.
      if (key) toInner({ __frame_embed_drop: true, key });
      return;
    }
    const target = key ? null : embedTargetOf(answer);
    if (!key && !target) return settle(e, 'blocked', 'upstream_error');
    dropFrame(e);
    e.target = target;
    e.shown = next;
    e.scheme = schemeOf(e);
    if (key) drawPlaceholder(e, key);
    else drawFrame(e, target!);
    setStatus(e, 'loading');
    awaitHello(e);
  }

  /** Runs a connector's tool and shows its app, where this view has connectors. */
  async function startApp(e: Embed, call: EmbedCall, gen: number): Promise<void> {
    if (!call.app) return;
    const { server, tool } = call.app;
    const module = (await whenInit())?.grants.has('mcp') ? await loadMcp() : null;
    if (gen !== e.gen) return;
    if (!module) return settle(e, 'fallback', 'unsupported');
    dropFrame(e);
    e.root?.replaceChildren();
    e.target = null;
    e.shown = call;
    e.scheme = schemeOf(e);
    setStatus(e, 'loading');
    e.app = module.app(server, tool, call.input, {
      draw: (html) => drawApp(e, server, html),
      scheme: () => e.scheme,
      live: () => setStatus(e, 'live'),
      height: (px) => resize(e, { height: px, fills: false }),
      open: openInTab,
      failed: (error) => {
        const code = isRecord(error) && typeof error.code === 'string' ? error.code : '';
        console.warn(`openArtifacts.embed: ${tool} of ${server}:`, error);
        if (EMBED_APP_REFUSED.includes(code)) settle(e, 'blocked', 'needs_allow');
        else settle(e, 'fallback', code.startsWith('capability_') ? 'unsupported' : 'failed');
      },
    });
  }

  function removeEmbed(e: Embed, reason: 'removed' | 'replaced' = 'removed'): void {
    if (e.removed) return;
    e.removed = true;
    e.gen++;
    dropFrame(e);
    dropOverlay(e);
    embedSlots.delete(e);
    e.waiting = false;
    e.target = null;
    e.shown = null;
    if (reason === 'removed') e.statusFns.clear();
    e.messageFns.clear();
    if (e.el && pageEmbeds.get(e.el) === e) {
      pageEmbeds.delete(e.el);
      nearWatch?.unobserve(e.el);
    }
    const held = e.el ? embedRoots.get(e.el) : undefined;
    if (held && held.embed === e) {
      held.embed = null;
      held.root.replaceChildren(document.createElement('slot'));
    }
    setStatus(e, 'fallback', reason);
    e.statusFns.clear();
    tendEmbeds();
  }

  function listenTo<T>(set: Set<T>, fn: unknown, name: string): () => void {
    if (typeof fn !== 'function') throw embedFail(`${name}(listener) takes a function.`);
    set.add(fn as T);
    return () => void set.delete(fn as T);
  }

  function viewOf(e: Embed): PageEmbedView {
    return Object.freeze({
      get status() {
        return e.status;
      },
      get reason() {
        return e.reason;
      },
      get cause() {
        return e.cause;
      },
      update: (next: unknown) => applyEmbed(e, next),
      remove: () => removeEmbed(e),
      onStatus(fn: unknown) {
        const stop = listenTo(e.statusFns, fn, 'onStatus');
        if (e.removed) stop();
        hear('onStatus', fn as (state: PageEmbedState) => void, stateOf(e));
        return stop;
      },
      onMessage: (fn: unknown) => listenTo(e.messageFns, fn, 'onMessage'),
    });
  }

  async function renderEmbed(el: unknown, raw: unknown): Promise<PageEmbedView> {
    const e: Embed = {
      el: null, root: null, status: 'loading', reason: undefined, cause: undefined, gen: 0, removed: false, asked: null, call: null,
      shown: null, target: null, app: null, frame: null, box: null, key: null, spacer: null, sentShow: '', sentPlace: '', scheme: 'light',
      height: null, fills: false, near: false, waiting: false, used: false, missing: null, timer: null,
      watch: null, statusFns: new Set(), messageFns: new Set(),
    };
    const view = viewOf(e);
    if (typeof Element !== 'function' || !(el instanceof Element)) {
      setStatus(e, 'blocked', 'element');
      return view;
    }
    e.el = el;
    let held = embedRoots.get(el);
    // One embed per element: the next one takes the place (and the shadow root) of the one before.
    if (held?.embed) removeEmbed(held.embed, 'replaced');
    if (!held) {
      try {
        held = { root: el.attachShadow({ mode: 'closed' }), embed: null };
      } catch {
        setStatus(e, 'blocked', 'element');
        return view;
      }
      embedRoots.set(el, held);
    }
    held.embed = e;
    e.root = held.root;
    pageEmbeds.set(el, e);
    followPage();
    watchNear(e, el);
    await applyEmbed(e, raw);
    return view;
  }

  const embed: PageEmbed = {
    render: renderEmbed,
    get embedded() {
      return embedded;
    },
    host: () => (embedHost === null ? null : { id: embedHost }),
    input: () => clone(embedInput),
    onInput(fn: unknown): () => void {
      if (typeof fn !== 'function') throw embedFail('onInput(listener) takes a function.');
      const listener = fn as (input: Json | null) => void;
      if (!inputListeners.has(listener)) {
        inputListeners.add(listener);
        // The input this page has now, once, as if it had just come.
        if (embedInput !== null) {
          const at = embedInputGen;
          queueMicrotask(() => {
            if (inputListeners.has(listener) && at === embedInputGen) hear('onInput', listener, clone(embedInput));
          });
        }
      }
      return () => void inputListeners.delete(listener);
    },
    fit(to: unknown): void {
      const height = typeof to === 'number' && Number.isFinite(to) && to > 0 ? to : null;
      if (typeof to !== 'boolean' && height === null) throw embedFail('fit(to) takes true, false or a height in px.');
      fitting = to !== false;
      fitHeight = height;
      followHeight();
      queueHeight();
    },
    emit(data: unknown): boolean {
      const text = jsonText(data, EMBED_EMIT_MAX);
      if (text === null) throw embedFail(`emit(data) takes JSON of at most ${EMBED_EMIT_MAX} bytes.`);
      if (!embedded) return false;
      post({ __frame_embed_emit: true, data: JSON.parse(text) });
      return true;
    },
  };

  // ---- stubs, use(), window.openArtifacts -----------------------------------------------------------------------------------

  /**
   * `mcp` where this host serves no connectors (a hosted site): the shape of {@link mcp}, every call answering the
   * stub's code (`server_not_connected`). `server(name)` still hands out tools, `watchTool` an unsubscribe (its handler
   * gets the error), and `invalidate` does nothing, so a page written for connectors meets its error, not a TypeError.
   */
  function mcpStub(): object {
    const fail = (method: string) => (): Promise<never> => call<never>('mcp', method, {}, 'McpError');
    const callTool = fail('callTool');
    return Object.freeze({
      callTool,
      listTools: fail('listTools'),
      describeTool: fail('describeTool'),
      invalidate: (): void => undefined,
      watchTool: (...args: unknown[]): (() => void) => {
        const handler = args[3];
        if (typeof handler !== 'function') throw frameError('bad_request', 'watchTool(server, tool, input, handler, options?): handler is a function.', null, 'McpError');
        let off = false;
        callTool().catch((error: unknown) => {
          if (off) return;
          try {
            (handler as McpMethod)({ type: 'error', error });
          } catch (e) {
            console.error('openArtifacts.mcp.watchTool handler threw:', e);
          }
        });
        return () => {
          off = true;
        };
      },
      server: (name: unknown): object => {
        if (typeof name !== 'string' || !name) throw frameError('bad_request', 'mcp.server(name): the connector\'s name, as declared.', null, 'McpError');
        return new Proxy(Object.freeze({}), {
          get: (_t, tool) => (typeof tool !== 'string' || tool === 'then' || tool === 'toJSON' ? undefined : callTool),
        });
      },
    });
  }

  /** A declared capability this host cannot serve: every method answers its error code. */
  function stub(name: string): object {
    if (name === 'mcp') return mcpStub();
    // `sample` is itself called (`await sample(prompt)`): its stub is a function that answers the code too.
    return new Proxy(
      name === 'sample' ? () => {} : {},
      {
        apply: () => call(name, 'call', {}),
        get: (_t, prop) => {
          if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined;
          if (prop === 'available') return true;
          return () => call(name, String(prop), {});
        },
      },
    );
  }

  // ---- media: speech, transcripts, pictures, music, sound and video from the person's sources ------------------------

  /**
   * One media call: the request (its kind added) goes to the inner shell, which streams it from frame-host; progress
   * comes back as `__frame_cap_p`, the end as the answer. Aborting the signal asks the shell to cancel it.
   */
  /** A media failure as the page gets it: an `Error` whose `code` is a media error code (and its `fix`, when there is one). */
  const mediaFailure = (e: unknown): never => {
    if (e instanceof Error && typeof (e as { code?: unknown }).code === 'string') throw e;
    const r = isRecord(e) ? e : {};
    throw frameError(r.code, r.message ?? String(e), typeof r.fix === 'string' ? { fix: r.fix } : undefined, 'MediaError');
  };

  function mediaCall(kind: 'speech' | 'transcript' | 'image' | 'music' | 'sfx' | 'video', request: unknown, options: unknown): Promise<never> {
    if (!isRecord(request) || Array.isArray(request)) return Promise.reject(frameError('invalid_request', `media.${kind}: the request is an object.`, null, 'MediaError'));
    const o = isRecord(options) ? options : {};
    const signal = typeof AbortSignal !== 'undefined' && o.signal instanceof AbortSignal ? o.signal : undefined;
    const onProgress = typeof o.onProgress === 'function' ? (o.onProgress as (p: unknown) => void) : undefined;
    if (signal?.aborted) return Promise.reject(frameError('cancelled', 'The call was cancelled before it was sent.', null, 'MediaError'));
    const { kind: _kind, ...rest } = request;
    let id = '';
    const onAbort = (): void => {
      if (id) call('media', 'cancel', { call: id }).catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const progress = onProgress
      ? (p: unknown): void => {
          if (isRecord(p) && typeof p.done === 'number') onProgress({ done: p.done, ...(typeof p.total === 'number' ? { total: p.total } : {}), ...(typeof p.note === 'string' ? { note: p.note } : {}) });
        }
      : undefined;
    return call<never>('media', 'call', { request: { ...rest, kind } }, 'MediaError', undefined, { onId: (given) => (id = given), ...(progress ? { onProgress: progress } : {}) })
      .catch(mediaFailure)
      .finally(() => signal?.removeEventListener('abort', onAbort));
  }
  const media: PageCapabilities['media'] = {
    limits: () => call<never>('media', 'limits', {}, 'MediaError').catch(mediaFailure),
    speech: (request, options) => mediaCall('speech', request, options),
    transcript: (request, options) => mediaCall('transcript', request, options),
    image: (request, options) => mediaCall('image', request, options),
    music: (request, options) => mediaCall('music', request, options),
    sfx: (request, options) => mediaCall('sfx', request, options),
    video: (request, options) => mediaCall('video', request, options),
    provenance: (ref) =>
      call<{ provenance?: unknown }>('media', 'provenance', { ref: String(ref ?? '') }, 'MediaError').then(
        (out) => (isRecord(out) && isRecord(out.provenance) ? (out.provenance as never) : null),
        mediaFailure,
      ),
  };

  // ---- artifacts: the person's other artifacts, read without showing them -------------------------------------------

  const ARTIFACTS_WATCH_MS = 3000;
  const ARTIFACTS_WATCH_MIN_MS = 1000;
  const artifacts: PageArtifacts = {
    info: (link: unknown) => call<Awaited<ReturnType<PageArtifacts['info']>>>('artifacts', 'info', { link: typeof link === 'string' ? link : '' }, 'ArtifactsError'),
    open: (link: unknown) => call<{ id: string }>('artifacts', 'open', { link: typeof link === 'string' ? link : '' }, 'ArtifactsError'),
    watch(link: unknown, handler: unknown, options?: unknown) {
      if (typeof handler !== 'function') throw frameError('invalid_argument', 'watch(link, handler, options?): handler is a function.', null, 'ArtifactsError');
      const listener = handler as Parameters<PageArtifacts['watch']>[1];
      const asked = isRecord(options) ? Number(options.every) : NaN;
      const every = Math.max(ARTIFACTS_WATCH_MIN_MS, Number.isFinite(asked) ? asked : ARTIFACTS_WATCH_MS);
      const onError = isRecord(options) && typeof options.onError === 'function' ? (options.onError as (error: unknown) => void) : null;
      let stopped = false;
      let last: string | null = null;
      // The code of the failure last told, so the same one is told once, not at every look.
      let failing: string | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let looking = false;
      const look = async (): Promise<void> => {
        timer = undefined;
        if (stopped || looking) return;
        if (document.visibilityState !== 'hidden') {
          looking = true;
          try {
            const info = await artifacts.info(link as string);
            const seen = JSON.stringify(info);
            // After a failure the handler hears the outline again, changed or not: the page said it was gone.
            if (!stopped && (seen !== last || failing !== null)) {
              last = seen;
              failing = null;
              try {
                listener(info);
              } catch (e) {
                console.error('openArtifacts.artifacts watch handler threw:', e);
              }
            }
          } catch (error) {
            // Tried again at the next look; told once for as long as it fails the same way.
            const code = isRecord(error) && typeof error.code === 'string' ? error.code : 'upstream_error';
            if (!stopped && onError && code !== failing) {
              failing = code;
              try {
                onError(error);
              } catch (e) {
                console.error('openArtifacts.artifacts watch onError threw:', e);
              }
            }
          }
          looking = false;
        }
        if (!stopped) timer = setTimeout(() => void look(), every);
      };
      const back = (): void => {
        if (stopped || document.visibilityState === 'hidden') return;
        clearTimeout(timer);
        void look();
      };
      document.addEventListener('visibilitychange', back);
      void look();
      return () => {
        stopped = true;
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', back);
      };
    },
  };

  const namespaces = { db, artifact: self, assets, downloads, user, permissions, room, comments, network, embed, media, artifacts } satisfies Omit<PageCapabilities, 'self' | 'hot' | 'sample'>;
  const mounted: Record<string, object> = Object.create(null);
  
  function namespaceOf(key: string): object | null {
    if (stubs.indexOf(key) >= 0) return (mounted[key] ||= stub(key));
    if (key === 'sample') return sample;
    if (key === 'mcp') return mcp;
    if (!Object.hasOwn(namespaces, key)) return null;
    if (!mounted[key]) {
      const ns: Record<string, unknown> = Object.create(null);
      const src = namespaces[key as keyof typeof namespaces];
      for (const k of Object.keys(src)) Object.defineProperty(ns, k, Object.getOwnPropertyDescriptor(src, k)!);
      delete ns.then;
      mounted[key] = Object.freeze(ns);
    }
    return mounted[key];
  }

  /** The `/_f/<ver>/` segment of this page: the `ver` of a `__frame_cap_want`. */
  let pageVer = ((/^\/_f\/([^/]{1,128})\//.exec(location.pathname) || [])[1] as string | undefined) || '0';

  // ---- hot: what the page keeps across a reload after its files change ------------------------------------------------

  /**
   * Before the inner shell loads the page again for a change of its files, it asks for a capture (`__frame_hot_capture`):
   * the page's `snapshot` runs and its JSON goes into this tab's session storage, which the next view of the same page
   * reads at its start as `hot.data`. A page that registered `accept` is offered the change first (`__frame_hot_update`)
   * and answers with a verdict: applied in place, deferred, or reload.
   */
  const HOT_MAX_BYTES = 262_144;
  const HOT_FRESH_MS = 10_000;
  const HOT_NOTE = /^[a-z0-9._:-]{1,64}$/;
  const HOT_HANDOFFS: readonly PageHotHandoff[] = ['ok', 'empty', 'snapshot_error', 'snapshot_timeout', 'unclonable', 'oversize', 'unavailable'];
  const VERSIONED_PATH = /^\/_f\/([^/]{1,128})\//;
  interface HotRecord {
    at: number;
    path: string;
    gen: number;
    ver: string;
    handoff: PageHotHandoff;
    note?: string;
    data?: string;
  }
  /** Inside another page of the artifact (a frame of the same origin), not straight in the shell's frame. */
  const nestedFrame = ((): boolean => {
    try {
      return window.frameElement !== null;
    } catch {
      return true;
    }
  })();
  const hotStore: Storage | null = (() => {
    try {
      return window.sessionStorage;
    } catch {
      return null;
    }
  })();
  /** Each tab of the shell names this frame's window `{"tab": "<id>"}` and keeps its own handover. */
  const hotKey = ((): string => {
    try {
      const tab: unknown = JSON.parse(window.name)?.tab;
      if (typeof tab === 'string' && /^[0-9a-z]{1,32}$/.test(tab)) return `open-artifacts:hot:${tab}`;
    } catch {
      // not a name the shell gave
    }
    return 'open-artifacts:hot';
  })();
  /** This page within the artifact: its path under `/_f/<ver>/`, `index.html` left off. */
  const hotPath = (/^\/_f\/[^/]{1,128}\/(.*)$/.exec(location.pathname)?.[1] ?? location.pathname).replace(/(^|\/)index\.html$/, '$1');
  const hotNote = (value: unknown): string | undefined => (typeof value === 'string' && HOT_NOTE.test(value) ? value : undefined);

  function isHotRecord(value: unknown): value is HotRecord {
    return (
      isRecord(value) && typeof value.at === 'number' && typeof value.path === 'string' && typeof value.gen === 'number' &&
      typeof value.ver === 'string' && HOT_HANDOFFS.includes(value.handoff as PageHotHandoff) &&
      (value.data === undefined || typeof value.data === 'string')
    );
  }

  /** The handover this view starts from: taken once, and only when it is fresh and for this page. */
  function takeHandover(): HotRecord | null {
    if (!framed || nestedFrame || !hotStore) return null;
    let raw: string | null = null;
    try {
      raw = hotStore.getItem(hotKey);
      hotStore.removeItem(hotKey);
    } catch {
      return null;
    }
    if (raw === null) return null;
    try {
      const value: unknown = JSON.parse(raw);
      return isHotRecord(value) && value.path === hotPath && Date.now() - value.at <= HOT_FRESH_MS ? value : null;
    } catch {
      return null;
    }
  }

  const handover = takeHandover();
  let hotData: unknown = {};
  let hotFrom: PageHotOrigin | null = null;
  if (handover) {
    let handoff = handover.handoff;
    if (handoff === 'ok' && handover.data !== undefined) {
      try {
        hotData = JSON.parse(handover.data);
      } catch {
        handoff = 'unclonable';
      }
    }
    hotFrom = Object.freeze({ ver: handover.ver, handoff, ...(handover.note ? { note: handover.note } : {}) });
  }
  const hotGen = handover ? handover.gen : 0;
  /** Made on first use of `hot.signal`; one made after the capture starts aborted. */
  let hotAbort: AbortController | null = null;
  let hotLeaving = false;
  function hotSignal(): AbortSignal {
    if (!hotAbort) {
      hotAbort = new AbortController();
      if (hotLeaving) hotAbort.abort();
    }
    return hotAbort.signal;
  }
  let snapshotTaker: ((options: { readonly timeoutMs: number }) => unknown) | null = null;
  let updateHandler: ((update: PageHotUpdate) => unknown) | null = null;
  let startHandler: ((data: unknown) => unknown) | null = null;
  /** The note the page gave its own reload, kept for the next view's `from`. */
  let leavingNote: string | undefined;

  function hotDemand(): void {
    post({ __frame_hot_demand: true, snapshot: snapshotTaker !== null, accept: updateHandler !== null });
  }

  function storeHandover(gen: number, handoff: PageHotHandoff, data?: string): PageHotHandoff {
    if (!hotStore) return 'unavailable';
    const record: HotRecord = { at: Date.now(), path: hotPath, gen, ver: pageVer, handoff, ...(leavingNote ? { note: leavingNote } : {}), ...(data !== undefined ? { data } : {}) };
    try {
      hotStore.setItem(hotKey, JSON.stringify(record));
      return handoff;
    } catch {
      return 'unavailable';
    }
  }

  /** The shell is about to load the page again: hand over what `snapshot` returns, then say how it went. */
  function onHotCapture(d: Record<string, unknown>): void {
    if (nestedFrame) return;
    const capture = typeof d.gen === 'number' ? d.gen : 0;
    const timeoutMs = typeof d.timeoutMs === 'number' && d.timeoutMs >= 0 ? Math.min(d.timeoutMs, 60_000) : 1000;
    try {
      hotLeaving = true;
      hotAbort?.abort();
    } catch {
      // an abort listener threw
    }
    let done = false;
    const finish = (handoff: PageHotHandoff, data?: string): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      post({ __frame_hot_snapshot: true, gen: capture, handoff: storeHandover(hotGen + 1, handoff, data) });
    };
    const take = snapshotTaker;
    const timer = setTimeout(() => finish('snapshot_timeout'), timeoutMs);
    if (!take) return finish('empty');
    Promise.resolve()
      .then(() => take(Object.freeze({ timeoutMs })))
      .then(
        (value) => {
          let text: string | undefined;
          try {
            text = JSON.stringify(value);
          } catch {
            return finish('unclonable');
          }
          if (typeof text !== 'string') return finish('unclonable');
          if (new TextEncoder().encode(text).length > HOT_MAX_BYTES) return finish('oversize');
          finish('ok', text);
        },
        () => finish('snapshot_error'),
      );
  }

  /** Moves this view's address to `ver`, so its relative URLs load that version's files. */
  function adoptVersion(ver: string): void {
    const m = VERSIONED_PATH.exec(location.pathname);
    if (!m) return;
    try {
      history.replaceState(history.state, '', `/_f/${encodeURIComponent(ver)}/${location.pathname.slice(m[0].length)}${location.search}${location.hash}`);
    } catch {
      // the address stays; the page still has the change
    }
    pageVer = ver;
  }

  /** The files changed and the page said it decides (`accept`): offer the change and answer with what it chose. */
  function onHotUpdate(d: Record<string, unknown>): void {
    const id = d.id;
    if (typeof id !== 'number') return;
    const fromVer = isRecord(d.from) && typeof d.from.ver === 'string' ? d.from.ver : pageVer;
    const toVer = isRecord(d.to) && typeof d.to.ver === 'string' ? d.to.ver : '';
    const changed = Array.isArray(d.changed) ? Object.freeze(d.changed.filter((p: unknown): p is string => typeof p === 'string')) : null;
    const timeoutMs = typeof d.timeoutMs === 'number' && d.timeoutMs >= 0 ? Math.min(d.timeoutMs, 60_000) : 1500;
    const handle = updateHandler;
    if (!handle || !toVer) return post({ __frame_hot_verdict: true, id, verdict: 'restart' });
    let verdict: 'applied' | 'deferred' | 'restart' | null = null;
    let note: string | undefined;
    let hard = false;
    let answered = false;
    const decide = (choice: 'applied' | 'deferred' | 'restart'): boolean => {
      if (answered || verdict !== null) return false;
      verdict = choice;
      return true;
    };
    const update: PageHotUpdate = Object.freeze({
      from: Object.freeze({ ver: fromVer }),
      to: Object.freeze({ ver: toVer }),
      changed,
      adopt(): void {
        if (decide('applied')) adoptVersion(toVer);
      },
      defer(): void {
        decide('deferred');
      },
      restart(options?: PageHotRestart): void {
        if (!decide('restart')) return;
        note = hotNote(options?.note);
        hard = options?.required === 'hard-reload';
      },
    });
    const answer = (): void => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      const chosen = verdict ?? 'restart';
      if (chosen === 'restart' && note) leavingNote = note;
      post({ __frame_hot_verdict: true, id, verdict: chosen, ...(chosen === 'restart' && hard ? { required: 'hard-reload' } : {}) });
    };
    const timer = setTimeout(answer, timeoutMs);
    Promise.resolve()
      .then(() => handle(update))
      .then(answer, (error: unknown) => {
        // A handler that threw has not taken the change, whatever it called first.
        if (verdict === 'applied') adoptVersion(fromVer);
        verdict = 'restart';
        note ??= 'accept_error';
        answer();
        setTimeout(() => {
          throw error;
        });
      });
  }

  const hot: PageHot = Object.freeze({
    get data(): unknown {
      return hotData;
    },
    get from(): PageHotOrigin | null {
      return hotFrom;
    },
    get gen(): number {
      return hotGen;
    },
    get signal(): AbortSignal {
      return hotSignal();
    },
    snapshot(take: (options: { readonly timeoutMs: number }) => unknown): void {
      if (typeof take !== 'function') return;
      const first = snapshotTaker === null;
      snapshotTaker = take;
      if (first) hotDemand();
    },
    ready(start: (data: unknown) => unknown): void {
      if (typeof start !== 'function' || startHandler !== null) return;
      startHandler = start;
      queueMicrotask(() => {
        const result = start(hotData);
        if (!result || typeof (result as { then?: unknown }).then !== 'function') return;
        // Restoring takes a while: the view stays covered until it is done (or a few seconds pass).
        post({ __frame_reveal_hold: true });
        let released = false;
        const release = (): void => {
          if (released) return;
          released = true;
          post({ __frame_reveal_ready: true });
        };
        setTimeout(release, 5000);
        Promise.resolve(result).then(release, release);
      });
    },
    accept(handle: (update: PageHotUpdate) => unknown): void {
      if (typeof handle !== 'function') return;
      const first = updateHandler === null;
      updateHandler = handle;
      if (first) hotDemand();
    },
    restart(options?: PageHotRestart): void {
      const note = hotNote(options?.note);
      if (note) leavingNote = note;
      post({ __frame_hot_restart: true, ...(options?.required === 'hard-reload' ? { required: 'hard-reload' } : {}) });
    },
  });

  function want(cap: string): Promise<object | null> {
    return new Promise((resolve) => {
      const done = (value: object | null): void => {
        clearTimeout(timer);
        wants.delete(cap);
        resolve(value);
      };
      const timer = setTimeout(() => done(null), WANT_TIMEOUT_MS);
      wants.set(cap, (g) => {
        if (typeof g.brokerGen === 'number') brokerGen = g.brokerGen;
        if (!isRecord(g.grant) || cap === 'network') return done(null);
        configs[cap] = isRecord(g.grant.config) ? g.grant.config : {};
        done(namespaceOf(cap));
      });
      post({ __frame_cap_want: true, cap: cap === 'artifact' ? 'self' : cap, ver: pageVer });
    });
  }

  const slots = new Map<string, Promise<object | null>>();
  const KNOWN = /^[a-z][a-z0-9]{0,23}$/;
  function use<Name extends string>(name: Name): Promise<PageNamespace<Name> | null>;
  function use(name: unknown): Promise<object | null> {
    if (typeof name !== 'string') return Promise.resolve(null);
    if (name === 'hot') return Promise.resolve(hot);
    const key = name === 'self' ? 'artifact' : name;
    if (!KNOWN.test(key) || (!Object.hasOwn(namespaces, key) && key !== 'sample' && key !== 'mcp' && stubs.indexOf(key) < 0)) return Promise.resolve(null);
    let slot = slots.get(key);
    if (!slot) {
      slot = whenInit().then((got) => {
        if (!got) return null;
        if (stubs.indexOf(key) >= 0) return namespaceOf(key);
        // sample.ts is fetched now, so the first call does not wait for it (it resolves either way).
        if (got.grants.has(key)) return key === 'sample' ? loadSample().then(() => namespaceOf(key)) : key === 'mcp' ? loadMcp().then(() => namespaceOf(key)) : namespaceOf(key);
        if (got.capWants && got.usable.includes(key)) return want(key);
        return null;
      });
      if (boot.debug) slot.then((ns) => ns || post({ __open_artifacts_console: true, level: 'warn', text: `use(${name}) → null` }));
      slots.set(key, slot);
    }
    return slot;
  }

  const openArtifacts: Record<string, unknown> = { __openArtifactsFrame: true, contract: boot.contract, use };
  // Here: the declared capabilities are also direct properties from the start (the original pages read
  
  for (const g of grants) {
    const ns = namespaceOf(g);
    if (ns) openArtifacts[g] = ns;
  }
  if (grants.indexOf('artifact') >= 0) openArtifacts.self = namespaceOf('artifact');
  openArtifacts.hot = hot;
  for (const s of stubs) openArtifacts[s] = namespaceOf(s);
  Object.defineProperty(window, 'openArtifacts', { value: Object.freeze(openArtifacts), configurable: false, writable: false, enumerable: false });
  // `window.claude`: the same frozen object, for pages written against that name. Not writable, but configurable, so a
  // classic script's top-level `const claude = window.claude` (or a `let`/`function`/`class claude`) still runs; a page
  // that redefines it changes only its own realm. A page that defined its own `window.claude` before this script keeps it.
  if (!Object.prototype.hasOwnProperty.call(window, 'claude')) {
    Object.defineProperty(window, 'claude', { value: w.openArtifacts, configurable: true, writable: false, enumerable: false });
  }
  // `window.openArtifact`: the name before the rename, kept as the same object so pages written then still run.
  // Configurable as `claude` is, so a new page may declare its own `openArtifact`.
  if (!Object.prototype.hasOwnProperty.call(window, 'openArtifact')) {
    Object.defineProperty(window, 'openArtifact', { value: w.openArtifacts, configurable: true, writable: false, enumerable: false });
  }

  // OPEN_ARTIFACTS_FRAME_DEBUG: the page's errors and warnings also go to the inner shell's console (a page on its own origin is
  // often out of reach of a developer tool attached to the top frame).
  if (boot.debug && framed) {
    const relay = (level: string, args: ArrayLike<unknown>): void => {
      const text = Array.prototype.map
        .call(args, (a: unknown) => {
          if (a instanceof Error) return a.stack || a.message;
          if (typeof a === 'string') return a;
          try {
            return JSON.stringify(a);
          } catch {
            return String(a);
          }
        })
        .join(' ')
        .slice(0, 4000);
      post({ __open_artifacts_console: true, level, text });
    };
    for (const level of ['error', 'warn'] as const) {
      const orig = console[level];
      console[level] = (...args: unknown[]) => {
        relay(level, args);
        orig.apply(console, args);
      };
    }
    window.addEventListener('error', (ev) => relay('error', [ev.error || ev.message]));
    window.addEventListener('unhandledrejection', (ev) => relay('error', ['unhandled rejection:', ev.reason]));
  }

  /** Asks for the page's behaviors once more, after a while: one second, then two, four and eight. */
  function loadBehaviorsAgain(tries = 0): void {
    if (tries >= MAX_BEHAVIOR_TRIES) return;
    setTimeout(() => {
      const script = document.createElement('script');
      script.src = PAGE_SRC;
      script.addEventListener('error', () => loadBehaviorsAgain(tries + 1));
      // Not left in the document, which a page may save as it is.
      for (const over of ['load', 'error']) script.addEventListener(over, () => script.remove());
      (document.head || document.documentElement).append(script);
    }, BEHAVIOR_WAIT_MS * 2 ** tries);
  }
  // They come with the script right after this one. When the server went away in between, links and forms would not
  // leave the frame, and a reload would lose the person's place.
  const onBehaviorsLost = (ev: Event): void => {
    if (!(ev.target instanceof HTMLScriptElement) || ev.target.getAttribute('src') !== PAGE_SRC) return;
    window.removeEventListener('error', onBehaviorsLost, true);
    loadBehaviorsAgain();
  };
  window.addEventListener('error', onBehaviorsLost, true);

  // On leaving, the page's subscriptions end.
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    for (const id of [...dbSubs.keys()]) dbCall('unsubscribe', { sub: id }).catch(() => {});
    dbSubs.clear();
    sampleModule?.pagehide();
    mcpModule?.pagehide();
  });

  connect();
  const signalReady = (): void => post({ __frame_ready: true, gate: 'init' });
  if (document.readyState === 'complete') setTimeout(signalReady, 0);
  else window.addEventListener('load', signalReady, { once: true });
})();
