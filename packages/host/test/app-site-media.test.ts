/**
 * Media on the site (`OA_MEDIA`, a plugin's `media`): the settings, the startup line, `connect-src`, what the Shell
 * and the home page are told (`cloud.media`), and the site's own source (`SITE_MEDIA_ROUTE`): only the owner or an
 * editor, in a browser; the plugin's hourly limit per artifact and kind, counted from the audit log; each call audited;
 * a failure said without the plugin's secrets. The viewer's own key never reaches the site: nothing here takes one.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it, test } from 'node:test';
import { SITE_MEDIA_ROUTE, SITE_MEDIA_VIDEO_FIX, SITE_MEDIA_VIDEO_REASON, siteMediaBase64, siteMediaBytes, type SiteMediaHourResponse, type SiteMediaMakeResponse } from '@openartifactsai/protocol';
import { mediaConnectSrc } from '../src/core/app/security.ts';
import { siteMakesMedia, siteMediaConfig } from '../src/core/app/site-media.ts';
import { ConfigError, mediaSummary, parseConfig } from '../src/core/config.ts';
import { bootOf, makeApp, type TestApp } from './app-fixture.ts';

/** A 1×1 PNG. */
const PNG = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex'));
const SECRET = 'house-media-token-0451';

/** `seconds` of silence as a 16-bit mono WAV file at 8 kHz. */
function wav(seconds: number): Uint8Array {
  const samples = Math.round(seconds * 8000);
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  bytes.set(Buffer.from('RIFF'), 0);
  view.setUint32(4, 36 + samples * 2, true);
  bytes.set(Buffer.from('WAVEfmt '), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set(Buffer.from('data'), 36);
  view.setUint32(40, samples * 2, true);
  return bytes;
}

test('OA_MEDIA: viewer-key unless off; OA_MEDIA_ENDPOINTS lists origins', () => {
  const base = { OA_SIGNING_KEYS: 's'.repeat(40) };
  assert.deepEqual(parseConfig(base).media, { mode: 'viewer-key' });
  assert.deepEqual(parseConfig({ ...base, OA_MEDIA: 'off' }).media, { mode: 'off' });
  assert.deepEqual(parseConfig({ ...base, OA_MEDIA_ENDPOINTS: 'https://api.openai.com, https://api.elevenlabs.io/' }).media, {
    mode: 'viewer-key',
    endpoints: ['https://api.openai.com', 'https://api.elevenlabs.io'],
  });
  assert.throws(() => parseConfig({ ...base, OA_MEDIA: 'site' }), (e: unknown) => e instanceof ConfigError && /OA_MEDIA/.test(e.message));
  assert.throws(() => parseConfig({ ...base, OA_MEDIA_ENDPOINTS: ' , ' }), /OA_MEDIA_ENDPOINTS/);
  assert.throws(() => parseConfig({ ...base, OA_MEDIA_ENDPOINTS: 'https://api.example.com/v1' }), /OA_MEDIA_ENDPOINTS/);
});

test('the startup line says how media is made, the site’s own source first', () => {
  assert.equal(mediaSummary(undefined), 'media: viewer key (any https endpoint)');
  assert.equal(mediaSummary({ mode: 'viewer-key', endpoints: ['https://api.openai.com'] }), 'media: viewer key (https://api.openai.com)');
  assert.equal(mediaSummary({ mode: 'off' }), "media: off for viewers' keys (OA_MEDIA=off)");
  assert.equal(mediaSummary({ mode: 'off' }, { label: 'House', kinds: ['image'] }), "media: off for viewers' keys (OA_MEDIA=off); image by House (the site's own source)");
});

test('connect-src: the listed endpoints, else https (and this computer’s http), nothing when off', () => {
  assert.equal(mediaConnectSrc({ appOrigin: 'https://a.example.com', media: { mode: 'off' } }), '');
  assert.equal(mediaConnectSrc({ appOrigin: 'https://a.example.com', media: { mode: 'viewer-key', endpoints: ['https://api.openai.com'] } }), 'https://api.openai.com');
  assert.equal(mediaConnectSrc({ appOrigin: 'https://a.example.com' }), 'https: http://localhost:* http://127.0.0.1:* http://[::1]:*');
  assert.equal(mediaConnectSrc({ appOrigin: 'http://localhost:4900', media: { mode: 'viewer-key' } }), 'https: http:');
});

/**
 * A plugin whose media is pictures (two an hour), speech and sound effects, and which says it makes video (a site
 * never does); what it was handed is kept, and it can be made to fail.
 */
function housePlugin(seen: Array<Record<string, unknown>>, behave: { fail?: boolean } = {}) {
  return {
    id: 'house-media',
    apiVersion: 1,
    name: 'House media',
    version: '1.0.0',
    config: { token: { type: 'secret', required: true } },
    media: {
      label: 'House',
      kinds: ['image', 'speech', 'sfx', 'video'],
      image: { references: false },
      sfx: { seconds: { min: 0.5, max: 5 }, maxCount: 2 },
      perHour: { image: 2 },
      create(input: Record<string, unknown>, ctx: { config: { token: string } }) {
        seen.push(input);
        if (behave.fail) throw new Error(`the service refused ${ctx.config.token}`);
        const request = input.request as { kind: string; count?: number };
        if (request.kind === 'sfx') return { files: Array.from({ length: request.count ?? 1 }, (_, i) => ({ mime: 'audio/wav', bytes: wav(0.5), n: i + 1 })), model: 'house-sfx' };
        return { files: [{ mime: 'image/png', bytes: PNG }], model: 'house-1' };
      },
    },
  };
}

describe('the site’s own media source', () => {
  const seen: Array<Record<string, unknown>> = [];
  const behave: { fail?: boolean } = {};
  let app: TestApp;
  before(async () => {
    app = await makeApp({ plugins: [{ plugin: housePlugin(seen, behave), config: { token: { env: 'HOUSE_TOKEN' } } }], env: { HOUSE_TOKEN: SECRET } });
  });
  after(async () => {
    await app.close();
  });

  const make = (artifact: string, cookie: string, request: unknown, extra: Record<string, unknown> = {}) => app.fetch(SITE_MEDIA_ROUTE, { cookie, body: { artifact, request, ...extra } });

  it('cloud.media names the source and keeps viewers’ keys; the shell page and the home page are told', async () => {
    // Read from the pages the site serves (the Worker loads its plugins per request, not into the test's context).
    // Video is left out of what the site makes, whatever the plugin says.
    const told = { viewerKey: true, site: { kinds: ['image', 'speech', 'sfx'], label: 'House', remote: true, image: { references: false }, sfx: { seconds: { min: 0.5, max: 5 }, maxCount: 2 } } };
    const ada = await app.person('Ada');
    const board = await app.artifact(ada.user, { title: 'Poster' });
    const shell = bootOf(await (await app.fetch(`/a/${board.id}`, { cookie: ada.cookie })).text()) as { cloud?: { media?: unknown } };
    assert.deepEqual(shell.cloud?.media, told);
    const home = bootOf(await (await app.fetch('/', { cookie: ada.cookie })).text(), '__OPEN_ARTIFACTS_HOME__') as { cloud?: { media?: unknown } };
    assert.deepEqual(home.cloud?.media, told);
  });

  it('the owner gets the files as base64; the plugin is handed the call and who asked; the call is audited', async () => {
    const ada = await app.person('Ann');
    const board = await app.artifact(ada.user, { title: 'Poster' });
    seen.length = 0;
    const response = await make(board.id, ada.cookie, { kind: 'image', prompt: 'A lighthouse at dusk' });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const answer = (await response.json()) as SiteMediaMakeResponse;
    assert.equal(answer.made.model, 'house-1');
    assert.deepEqual(siteMediaBytes(answer.made.files[0]!.data), PNG);
    assert.equal(answer.made.files[0]!.mime, 'image/png');
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0]!.request, { kind: 'image', prompt: 'A lighthouse at dusk' });
    assert.deepEqual(seen[0]!.from, { name: 'Ann', role: 'owner', userId: ada.user.id });
    assert.deepEqual(seen[0]!.inputs, []);
    const audit = await app.catalog.listAudit({ artifactId: board.id, actionPrefix: 'media.site.' });
    assert.deepEqual(audit.map((a) => [a.action, (a.detail as { kind: string }).kind, (a.detail as { plugin: string }).plugin]), [['media.site.made', 'image', 'house-media']]);
    assert.equal(JSON.stringify(audit).includes('lighthouse'), false, 'the audit keeps no prompt');
  });

  it('an editor may; a viewer, a commenter and someone without access may not', async () => {
    const owner = await app.person('Olga');
    const board = await app.artifact(owner.user, { title: 'Poster' });
    const role = async (name: string, level: 'viewer' | 'commenter' | 'editor') => {
      const person = await app.person(name);
      await app.catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: person.user.id, role: level, createdBy: owner.user.id });
      return person;
    };
    const editor = await role('Ed', 'editor');
    assert.equal((await make(board.id, editor.cookie, { kind: 'speech', lines: [{ text: 'Hi.' }] })).status, 200);
    for (const [name, level] of [['Vi', 'viewer'], ['Co', 'commenter']] as const) {
      const person = await role(name, level);
      const refused = await make(board.id, person.cookie, { kind: 'image', prompt: 'x' });
      assert.equal(refused.status, 403, level);
      assert.equal(((await refused.json()) as { code: string }).code, 'not_granted');
    }
    const stranger = await app.person('Stra');
    assert.notEqual((await make(board.id, stranger.cookie, { kind: 'image', prompt: 'x' })).status, 200);
    assert.notEqual((await make(board.id, '', { kind: 'image', prompt: 'x' })).status, 200, 'nobody signed in');
    // A write from another site is refused before anything.
    assert.equal((await app.fetch(SITE_MEDIA_ROUTE, { cookie: owner.cookie, origin: 'https://evil.example', body: { artifact: board.id, request: { kind: 'image', prompt: 'x' } } })).status, 403);
  });

  it('the hourly limit per artifact and kind: counted from the audit, refused with rate_limited, read with GET', async () => {
    const ada = await app.person('Hana');
    const board = await app.artifact(ada.user, { title: 'Poster' });
    const other = await app.artifact(ada.user, { title: 'Other' });
    for (let i = 0; i < 2; i++) assert.equal((await make(board.id, ada.cookie, { kind: 'image', prompt: `take ${i}` })).status, 200);
    const over = await make(board.id, ada.cookie, { kind: 'image', prompt: 'one more' });
    assert.equal(over.status, 429);
    const said = (await over.json()) as { code: string; message: string };
    assert.equal(said.code, 'rate_limited');
    assert.match(said.message, /made 2 image calls with House in the last hour, the most this site allows \(2\)/);
    // Speech has the site's default (30); another artifact has its own hour.
    assert.equal((await make(board.id, ada.cookie, { kind: 'speech', lines: [{ text: 'Still.' }] })).status, 200);
    assert.equal((await make(other.id, ada.cookie, { kind: 'image', prompt: 'elsewhere' })).status, 200);
    const hour = (await (await app.fetch(`${SITE_MEDIA_ROUTE}?artifact=${board.id}`, { cookie: ada.cookie })).json()) as SiteMediaHourResponse;
    assert.deepEqual(hour.hour, { image: { calls: 2, limit: 2 }, speech: { calls: 1, limit: 30 }, sfx: { calls: 0, limit: 30 } });
    const actions = (await app.catalog.listAudit({ artifactId: board.id, actionPrefix: 'media.site.' })).map((a) => a.action);
    assert.deepEqual(actions.sort(), ['media.site.made', 'media.site.made', 'media.site.made', 'media.site.refused'].sort());
  });

  it('a sound effect: the clips the plugin made, each numbered, as base64; audited with the kind', async () => {
    const ada = await app.person('Kai');
    const board = await app.artifact(ada.user, { title: 'Poster' });
    seen.length = 0;
    const response = await make(board.id, ada.cookie, { kind: 'sfx', prompt: 'a soft click', seconds: 0.5, count: 2 });
    assert.equal(response.status, 200, await response.clone().text());
    const answer = (await response.json()) as SiteMediaMakeResponse;
    assert.equal(answer.made.model, 'house-sfx');
    assert.deepEqual(answer.made.files.map((f) => [f.n, f.mime, siteMediaBytes(f.data).length]), [[1, 'audio/wav', 8044], [2, 'audio/wav', 8044]]);
    assert.deepEqual(seen[0]!.request, { kind: 'sfx', prompt: 'a soft click', seconds: 0.5, count: 2 });
    const audit = await app.catalog.listAudit({ artifactId: board.id, actionPrefix: 'media.site.' });
    assert.deepEqual(audit.map((a) => [a.action, (a.detail as { kind: string }).kind, (a.detail as { files: number }).files]), [['media.site.made', 'sfx', 2]]);
    // A loop it did not say it makes is refused before it runs.
    const loop = await make(board.id, ada.cookie, { kind: 'sfx', prompt: 'rain', loop: true });
    assert.equal(loop.status, 400);
    assert.match(((await loop.json()) as { message: string }).message, /House does not make seamless loops/);
    assert.equal(seen.length, 1);
  });

  it('video is refused, with why and what to do instead, though the plugin says it makes it; the plugin is never asked', async () => {
    const ada = await app.person('Lu');
    const board = await app.artifact(ada.user, { title: 'Poster' });
    seen.length = 0;
    const refused = await make(board.id, ada.cookie, { kind: 'video', prompt: 'a paper boat' });
    assert.equal(refused.status, 400);
    const said = (await refused.json()) as { code: string; message: string; fix?: string };
    assert.equal(said.code, 'unsupported');
    assert.equal(said.message, SITE_MEDIA_VIDEO_REASON);
    assert.equal(said.fix, SITE_MEDIA_VIDEO_FIX);
    assert.equal(seen.length, 0);
    const audit = await app.catalog.listAudit({ artifactId: board.id, actionPrefix: 'media.site.' });
    assert.deepEqual(audit.map((a) => [a.action, (a.detail as { kind: string }).kind, (a.detail as { reason: string }).reason]), [['media.site.refused', 'video', 'unsupported']]);
    const hour = (await (await app.fetch(`${SITE_MEDIA_ROUTE}?artifact=${board.id}`, { cookie: ada.cookie })).json()) as SiteMediaHourResponse;
    assert.equal('video' in hour.hour, false, 'no hour for a kind the site does not make');
  });

  it('what the source cannot make is refused before it runs; a bad request or input is refused', async () => {
    const ada = await app.person('Ivo');
    const board = await app.artifact(ada.user, { title: 'Poster' });
    seen.length = 0;
    const transcript = await make(board.id, ada.cookie, { kind: 'transcript', audio: '/_blob/0123456789abcdef0123456789abcdef' });
    assert.equal(transcript.status, 400);
    assert.match(((await transcript.json()) as { message: string }).message, /House does not make transcript/);
    const references = await make(board.id, ada.cookie, { kind: 'image', prompt: 'x', references: ['/_blob/0123456789abcdef0123456789abcdef'] }, { inputs: [{ name: 'reference-1', mime: 'image/png', data: siteMediaBase64(PNG) }] });
    assert.equal(references.status, 400, 'House takes no references');
    assert.equal(((await references.json()) as { code: string }).code, 'unsupported');
    assert.equal((await make(board.id, ada.cookie, { kind: 'image' })).status, 400);
    assert.equal((await make(board.id, ada.cookie, { kind: 'image', prompt: 'x' }, { inputs: 'nope' })).status, 400);
    assert.equal(seen.length, 0, 'the plugin was never asked');
  });

  it('a failure is a 502 in the media words, without the plugin’s secret, and is counted and audited', async () => {
    const ada = await app.person('Jo');
    const board = await app.artifact(ada.user, { title: 'Poster' });
    behave.fail = true;
    try {
      const failed = await make(board.id, ada.cookie, { kind: 'speech', lines: [{ text: 'Hi.' }] });
      assert.equal(failed.status, 502);
      const body = await failed.text();
      assert.equal(body.includes(SECRET), false, 'the secret is not said');
      assert.match(body, /House: the service refused/);
    } finally {
      behave.fail = false;
    }
    const audit = await app.catalog.listAudit({ artifactId: board.id, actionPrefix: 'media.site.' });
    assert.deepEqual(audit.map((a) => [a.action, (a.detail as { reason?: string }).reason]), [['media.site.failed', 'threw']]);
    assert.equal(app.logs.some((line) => line.includes(SECRET)), false, 'nor logged');
  });
});

describe('a site with no media of its own', () => {
  it('OA_MEDIA=off and no plugin: no media at all; the route has no source', async () => {
    const app = await makeApp({ env: { OA_MEDIA: 'off' } });
    try {
      assert.equal(siteMediaConfig(app.ctx), null);
      assert.equal(siteMakesMedia(app.ctx), false);
      const ada = await app.person('Ada');
      const board = await app.artifact(ada.user, { title: 'Poster' });
      const shell = bootOf(await (await app.fetch(`/a/${board.id}`, { cookie: ada.cookie })).text()) as { cloud?: { media?: unknown } };
      assert.equal(shell.cloud?.media, undefined);
      const asked = await app.fetch(SITE_MEDIA_ROUTE, { cookie: ada.cookie, body: { artifact: board.id, request: { kind: 'image', prompt: 'x' } } });
      assert.equal(asked.status, 404);
    } finally {
      await app.close();
    }
  });

  it('OA_MEDIA=off with a plugin that makes media: only the plugin’s kinds, and frames make media', () => {
    const plugins = { mediaSource: () => ({ plugin: 'house', description: { kinds: ['image' as const], label: 'House', remote: true }, perHour: { speech: 0, transcript: 0, image: 2 }, timeoutMs: 1000 }) } as unknown as Parameters<typeof siteMediaConfig>[0]['plugins'];
    const ctx = { config: { media: { mode: 'off' as const } }, plugins };
    assert.deepEqual(siteMediaConfig(ctx), { viewerKey: false, site: { kinds: ['image'], label: 'House', remote: true } });
    assert.equal(siteMakesMedia(ctx), true);
  });

  it('by default viewers’ own keys make it, and the endpoints listed are said', async () => {
    const app = await makeApp({ env: { OA_MEDIA_ENDPOINTS: 'https://api.openai.com' } });
    try {
      assert.deepEqual(siteMediaConfig(app.ctx), { viewerKey: true, endpoints: ['https://api.openai.com'] });
    } finally {
      await app.close();
    }
  });
});
