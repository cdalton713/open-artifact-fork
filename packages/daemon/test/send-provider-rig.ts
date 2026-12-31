/** What the tests of the send providers share: a job on disk, a context like the service's, and a look at what was said. */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SendStep } from '@openartifactsai/protocol';
import { SendFailure, type SendContext, type SendJob, type SendOutcome, type SendPictureFile, type SendProvider, type SendTokens } from '../src/send/provider.ts';
import { testVideo } from '../src/send/providers/micropub-check.ts';
import type { FakeSendServer } from '../../../e2e/lib/fake-send-services.mjs';

const HEADS = { 'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'image/jpeg': [0xff, 0xd8, 0xff, 0xe0], 'image/gif': [0x47, 0x49, 0x46, 0x38], docx: [0x50, 0x4b, 0x03, 0x04] };

/** Bytes that begin like a file of that type; the same `seed` is the same file. */
export function fileOf(type: keyof typeof HEADS, size = 200, seed = 'a'): Buffer {
  const rest = Buffer.alloc(size - HEADS[type].length, createHash('sha256').update(seed).digest());
  return Buffer.concat([Buffer.from(HEADS[type]), rest]);
}

const EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif' };

export function picture(type: 'image/png' | 'image/jpeg' | 'image/gif' = 'image/png', size = 200, seed = 'a'): SendPictureFile {
  const bytes = fileOf(type, size, seed);
  const key = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  const path = join(tempDir('send-picture-'), `${key}.${EXTENSION[type]}`);
  writeFileSync(path, bytes);
  return { path, mime: type, bytes: size, key };
}

/** An MP4; the same `seed` is the same file. */
export function video(seed = 'a'): SendPictureFile {
  // A box of a kind no player knows, at the end: it still is the same video.
  const bytes = Buffer.concat([testVideo(), Buffer.from([0, 0, 0, 8 + seed.length]), Buffer.from(`free${seed}`)]);
  const key = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  const path = join(tempDir('send-video-'), `${key}.mp4`);
  writeFileSync(path, bytes);
  return { path, mime: 'video/mp4', bytes: bytes.length, key };
}

/** An article with these pictures, `p1` and on, in its text, and with these videos, `v1` and on, when there are any. */
export function articleJob(
  pictures: (SendPictureFile & { formula?: boolean })[],
  more: Partial<SendJob> & { html?: string; markdown?: string; videos?: SendPictureFile[]; characters?: number; digest?: string } = {},
): SendJob {
  const { html, markdown, videos, characters, digest, ...rest } = more;
  const dir = tempDir('send-article-');
  const file = join(dir, 'article.json');
  writeFileSync(file, '{}');
  return {
    title: 'A title',
    language: 'zh-CN',
    format: 'article',
    file: { path: file, mime: 'application/json', bytes: 2, name: 'article.json' },
    article: {
      v: 1,
      title: 'A title',
      digest: digest ?? 'The first words.',
      language: 'zh-CN',
      html: html ?? `<p style="margin:0">Words.</p>${pictures.map((_, i) => `<p><img src="oa-picture:p${i + 1}" alt="p${i + 1}" style="width:100%"></p>`).join('')}`,
      characters: characters ?? 100,
      pictures: pictures.map((p, i) => ({ name: `p${i + 1}`, key: p.key, file: `pictures/p${i + 1}`, path: p.path, mime: p.mime, bytes: p.bytes, alt: '', w: 10, h: 10, ...(p.formula ? { formula: true } : {}) })),
      notes: [],
      ...(markdown === undefined ? {} : { markdown }),
      ...(videos ? { videos: videos.map((v, i) => ({ name: `v${i + 1}`, key: v.key, file: `videos/v${i + 1}`, path: v.path, mime: v.mime, bytes: v.bytes, title: `clip ${i + 1}` })) } : {}),
    },
    fields: {},
    pictures: {},
    force: false,
    ...rest,
  };
}

/** What a send is given when it replaces what an earlier one made, as the service makes it from its record. */
export const after = (before: SendJob, { remote }: SendOutcome): Pick<SendJob, 'previous' | 'last'> => ({ previous: remote, last: { title: before.title, fields: before.fields } });

export function docxJob(more: Partial<SendJob> & { size?: number } = {}): SendJob {
  const { size = 5000, ...rest } = more;
  const path = join(tempDir('send-docx-'), 'doc.docx');
  writeFileSync(path, fileOf('docx', size, 'docx'));
  return {
    title: 'A title',
    language: 'en',
    format: 'docx',
    file: { path, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: size, name: 'A title.docx' },
    fields: {},
    pictures: {},
    force: false,
    ...rest,
  };
}

export interface Rig {
  ctx: SendContext;
  stop: AbortController;
  steps: { step: SendStep; done?: number; total?: number }[];
  logs: string[];
  /** The kept sign-in, when there is one. */
  tokens?: SendTokens;
  /** How often a token was renewed. */
  renewed: number;
  /** What sends left there without ending well, by the file's fingerprint; hand it to another rig as the service would. */
  left: Map<string, string>;
}

/** A context as the service makes it: one refresh at a time, its answer kept before it is used. */
export function rigOf(provider: SendProvider, settings: Record<string, string>, secrets: Record<string, string>, tokens?: SendTokens): Rig {
  const stop = new AbortController();
  let refreshing: Promise<string> | null = null;
  const rig: Rig = { stop, steps: [], logs: [], renewed: 0, left: new Map(), ...(tokens ? { tokens } : {}), ctx: undefined as unknown as SendContext };
  rig.ctx = {
    settings,
    secrets,
    signal: stop.signal,
    left: { get: (key) => rig.left.get(key), put: (key, is) => void rig.left.set(key, is) },
    progress: (step, done, total) => void rig.steps.push({ step, ...(done === undefined ? {} : { done, total: total! }) }),
    log: (line) => void rig.logs.push(line),
    async token({ renew = false } = {}) {
      if (!rig.tokens) throw new SendFailure('needs_sign_in', 'Sign in first.');
      if (!renew && rig.tokens.expiresAt > Date.now()) return rig.tokens.accessToken;
      refreshing ??= provider
        .signIn!.refresh({ settings, secrets, tokens: rig.tokens, signal: stop.signal })
        .then((fresh) => {
          rig.renewed++;
          rig.tokens = fresh;
          return fresh.accessToken;
        })
        .finally(() => (refreshing = null));
      return refreshing;
    },
  };
  return rig;
}

export const REDIRECT = (provider: SendProvider): string => `http://${provider.signIn!.callbackHost}:4800/api/open-artifacts.send.callback`;

/** Signs in as a browser would: the authorize page sends it straight back with a code. */
export async function signInAt(provider: SendProvider, settings: Record<string, string>, secrets: Record<string, string>): Promise<{ tokens: SendTokens; code: string; verifier: string; url: URL }> {
  const verifier = randomBytes(32).toString('base64url');
  const redirectUri = REDIRECT(provider);
  const url = new URL(provider.signIn!.authorizeUrl({ settings, redirectUri, state: 'state-1', challenge: createHash('sha256').update(verifier).digest('base64url') }));
  const page = await fetch(url, { redirect: 'manual' });
  assert.equal(page.status, 302, await page.text());
  const back = new URL(page.headers.get('location')!);
  assert.equal(back.origin + back.pathname, redirectUri);
  assert.equal(back.searchParams.get('state'), 'state-1');
  const code = back.searchParams.get('code')!;
  const tokens = await provider.signIn!.exchange({ settings, secrets, redirectUri, code, verifier, signal: new AbortController().signal });
  return { tokens, code, verifier, url };
}

/** The failure a promise ends in. */
export async function failureOf(work: Promise<unknown> | (() => unknown)): Promise<SendFailure> {
  try {
    await (typeof work === 'function' ? work() : work);
  } catch (error) {
    assert.ok(error instanceof SendFailure, `not a SendFailure: ${(error as Error)?.stack ?? String(error)}`);
    return error;
  }
  throw new assert.AssertionError({ message: 'it did not fail' });
}

/** Asserts that nothing said holds a secret, a token or an address with a query. */
export function assertClean(fake: FakeSendServer, secrets: string[], ...things: unknown[]): void {
  for (const thing of things) {
    const text = thing instanceof SendFailure ? JSON.stringify([thing.toError(), thing.log, String(thing), thing.stack, thing.cause ?? null]) : JSON.stringify(thing);
    for (const secret of [...secrets, ...fake.tokens()]) assert.ok(!text.includes(secret), `a secret in: ${text.replaceAll(secret, '<SECRET>')}`);
    assert.doesNotMatch(text, /access_token=|refresh_token=|client_secret=|upload_id=/);
    assert.doesNotMatch(text, /https?:\/\/[^\s"]*\?/);
  }
}
