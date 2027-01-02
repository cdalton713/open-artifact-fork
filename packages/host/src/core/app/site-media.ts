/**
 * Media on a site (`OA_MEDIA`, a host plugin's `media`): what the Shell is told (`cloud.media`), and the site's own
 * source (`SITE_MEDIA_ROUTE`).
 *
 * The viewer's own key never comes here: the Shell calls the vendor from the browser with it. This route serves only
 * the site's own source, a plugin's `media.create`, which the site pays for: for the owner or an editor of the artifact
 * (in a browser, not an agent's token), within the plugin's hourly limit per artifact and kind, each call in the
 * audit log (`media.site.made`, `media.site.failed`, `media.site.refused`). The files go back to the browser, which
 * stores them as the artifact's uploads where any edit is kept.
 *
 * Video is never made here, even by a plugin that says it makes it (`SITE_MEDIA_VIDEO_REASON`): one clip takes
 * minutes, longer than a request may wait, and the site keeps no task running that long. It is refused `unsupported`
 * with what to do instead.
 */

import {
  MEDIA_KINDS,
  SITE_MEDIA_ROUTE,
  mediaInputRefs,
  siteMediaBase64,
  siteMediaBytes,
  mediaUnsupported,
  pageMediaRequestProblem,
  siteMediaInputProblem,
  siteMediaKindFix,
  siteMediaKindProblem,
  type MediaKind,
  type MediaRequest,
  type SiteMediaConfig,
  type SiteMediaHourResponse,
  type SiteMediaInput,
  type SiteMediaMakeResponse,
  type SiteMediaWireFile,
} from '@openartifactsai/protocol';
import { httpError, json, readJson, type Router } from '../http.ts';
import type { HostConfig, Principal } from '../types.ts';
import type { AppCtx } from './services.ts';
import { personOf, reach } from './views.ts';

/** The most a call's JSON body may be: a 25 MB recording as base64, and the request. */
const MAKE_BODY_MAX = 36 * 1024 * 1024;
const HOUR_MS = 60 * 60_000;
/** Audit entries read to count an hour's calls (more than any limit a plugin would set is cut there). */
const HOUR_READ_MAX = 1000;
const MADE = 'media.site.made';
const FAILED = 'media.site.failed';

type MediaSource = NonNullable<ReturnType<NonNullable<AppCtx['plugins']>['mediaSource']>>;

/** The site's own source, or null. */
function sourceOf(ctx: Pick<AppCtx, 'plugins'>): MediaSource | null {
  return ctx.plugins?.mediaSource() ?? null;
}

/** `cloud.media` for the Shell: viewers' own keys (unless `OA_MEDIA=off`) and the site's own source. Null: no media here. */
export function siteMediaConfig(ctx: Pick<AppCtx, 'plugins'> & { config: Pick<HostConfig, 'media'> }): SiteMediaConfig | null {
  const viewerKey = ctx.config.media?.mode !== 'off';
  const source = sourceOf(ctx);
  const kinds = source ? source.description.kinds.filter((kind) => !siteMediaKindProblem(kind)) : [];
  if (!viewerKey && !kinds.length) return null;
  return {
    viewerKey,
    ...(viewerKey && ctx.config.media?.endpoints?.length ? { endpoints: [...ctx.config.media.endpoints] } : {}),
    ...(source && kinds.length ? { site: { ...source.description, kinds } } : {}),
  };
}

/** Whether media is made for pages and editors on this site (by viewers' keys or the site's own source). */
export function siteMakesMedia(ctx: Pick<AppCtx, 'plugins'> & { config: Pick<HostConfig, 'media'> }): boolean {
  return siteMediaConfig(ctx) !== null;
}

const refusedHere = (message: string): Error => httpError('not_granted', message, { status: 403 });

/** The artifact and the person, when they may use the site's own source for it. */
async function editorOf(request: Request, ctx: AppCtx, artifactId: string): Promise<{ access: Awaited<ReturnType<typeof reach>>['access']; principal: Principal; source: MediaSource }> {
  const source = sourceOf(ctx);
  if (!source) throw httpError('not_found', 'This site has no media source of its own.', { status: 404 });
  const seen = await reach(request, ctx, artifactId);
  // Made in a browser, for a page or an editor; an agent makes media on its own computer.
  if (seen.principal.kind === 'agent') throw refusedHere("The site's media source is for pages and editors in a browser.");
  if (seen.access.role !== 'owner' && seen.access.role !== 'editor') throw refusedHere('Only people who can edit this artifact can make media for it here.');
  return { access: seen.access, principal: seen.principal, source };
}

/** The calls of the hour by kind (made or failed: each one was asked of the source). */
async function hourCalls(ctx: AppCtx, artifactId: string): Promise<Partial<Record<MediaKind, number>>> {
  const since = new Date(ctx.now().getTime() - HOUR_MS).toISOString();
  const entries = await ctx.catalog.listAudit({ artifactId, actionPrefix: 'media.site.', limit: HOUR_READ_MAX });
  const out: Partial<Record<MediaKind, number>> = {};
  for (const entry of entries) {
    if (entry.at < since) break;
    if (entry.action !== MADE && entry.action !== FAILED) continue;
    const kind = (entry.detail as { kind?: unknown } | null)?.kind;
    if (typeof kind === 'string' && MEDIA_KINDS.includes(kind as MediaKind)) out[kind as MediaKind] = (out[kind as MediaKind] ?? 0) + 1;
  }
  return out;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The uploads the browser sent with the request, by name, decoded. */
function inputsOf(value: unknown): SiteMediaInput[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) throw httpError('invalid_argument', 'inputs: up to 20 files.');
  return value.map((each) => {
    if (!isRecord(each) || typeof each.name !== 'string' || typeof each.mime !== 'string' || typeof each.data !== 'string') throw httpError('invalid_argument', 'inputs[]: {name, mime, data (base64)}.');
    return { name: each.name.slice(0, 40), mime: each.mime.split(';')[0]!.trim().toLowerCase().slice(0, 120), bytes: siteMediaBytes(each.data) };
  });
}

/** One made file as JSON carries it. */
function wireFile(file: { mime: string; bytes: Uint8Array; name?: unknown; n?: unknown; words?: unknown; dur?: unknown; w?: unknown; h?: unknown }): SiteMediaWireFile {
  return {
    mime: file.mime,
    data: siteMediaBase64(file.bytes),
    ...(typeof file.name === 'string' ? { name: file.name.slice(0, 120) } : {}),
    ...(typeof file.n === 'number' ? { n: file.n } : {}),
    ...(Array.isArray(file.words) ? { words: file.words as SiteMediaWireFile['words'] } : {}),
    ...(typeof file.dur === 'number' ? { dur: file.dur } : {}),
    ...(typeof file.w === 'number' ? { w: file.w } : {}),
    ...(typeof file.h === 'number' ? { h: file.h } : {}),
  };
}

/** The site's own source's routes. */
export function siteMediaRoutes(router: Router<AppCtx>): void {
  router.get(SITE_MEDIA_ROUTE, async (request, ctx) => {
    const artifactId = new URL(request.url).searchParams.get('artifact') ?? '';
    const { source } = await editorOf(request, ctx, artifactId);
    const calls = await hourCalls(ctx, artifactId);
    const hour: SiteMediaHourResponse['hour'] = {};
    for (const kind of source.description.kinds) if (!siteMediaKindProblem(kind)) hour[kind] = { calls: calls[kind] ?? 0, limit: source.perHour[kind] ?? 0 };
    const answer: SiteMediaHourResponse = { hour };
    return json(answer, { headers: { 'cache-control': 'no-store' } });
  });

  router.post(SITE_MEDIA_ROUTE, async (request, ctx) => {
    const body = await readJson<Record<string, unknown>>(request, MAKE_BODY_MAX);
    const artifactId = isRecord(body) && typeof body.artifact === 'string' ? body.artifact : '';
    const { access, principal, source } = await editorOf(request, ctx, artifactId);
    const asked = pageMediaRequestProblem(body.request);
    if (asked) throw httpError('invalid_argument', asked);
    const req = body.request as MediaRequest;
    const kind = req.kind;
    const person = personOf(principal);
    const actor = { actorKind: principal.kind, actorId: principal.kind === 'anonymous' ? null : principal.id } as const;
    const audit = (action: string, detail: Record<string, unknown>): Promise<unknown> =>
      ctx.catalog.appendAudit({ ...actor, artifactId, action, detail: { kind, plugin: source.plugin, ...detail } }).catch(() => undefined);
    const notHere = siteMediaKindProblem(kind);
    if (notHere) {
      await audit('media.site.refused', { reason: 'unsupported' });
      const fix = siteMediaKindFix(kind);
      throw httpError('unsupported', notHere, { status: 400, ...(fix ? { fix } : {}) });
    }
    const unsupported = source.description.kinds.includes(kind) ? mediaUnsupported(req, source.description) : `${source.description.label} does not make ${kind}.`;
    if (unsupported) throw httpError('unsupported', unsupported, { status: 400 });
    const inputs = inputsOf(body.inputs);
    const inputProblem = siteMediaInputProblem(req, inputs);
    if (inputProblem) throw httpError('invalid_argument', inputProblem);
    const limit = source.perHour[kind] ?? 0;
    if (limit > 0) {
      const calls = (await hourCalls(ctx, artifactId))[kind] ?? 0;
      if (calls >= limit) {
        await audit('media.site.refused', { reason: 'rate_limited', limit });
        throw httpError('rate_limited', `This artifact made ${calls} ${kind} calls with ${source.description.label} in the last hour, the most this site allows (${limit}).`, { status: 429 });
      }
    }
    const started = ctx.now().getTime();
    const named = new Set(mediaInputRefs(req).map((each) => each.name));
    const made = await ctx.plugins!.makeMedia(
      {
        artifact: access.artifact,
        from: { name: person?.name ?? (principal.kind === 'guest' ? principal.name : 'Guest'), role: access.role, ...(person ? { userId: person.id } : {}) },
        request: req,
        inputs: inputs.filter((input) => named.has(input.name)),
      },
      request.signal,
    );
    const ms = ctx.now().getTime() - started;
    if (!made.ok) {
      await audit(FAILED, { reason: made.reason, ms });
      throw httpError('server_failed', `${source.description.label}: ${made.message}`, { status: 502 });
    }
    const files = made.made.files.map(wireFile);
    await audit(MADE, { ms, files: files.length, bytes: made.made.files.reduce((sum, f) => sum + f.bytes.length, 0), ...(typeof made.made.model === 'string' ? { model: made.made.model.slice(0, 120) } : {}) });
    const { files: _bytes, ...rest } = made.made;
    const answer: SiteMediaMakeResponse = { made: { ...rest, files } };
    return json(answer, { headers: { 'cache-control': 'no-store' } });
  });
}
