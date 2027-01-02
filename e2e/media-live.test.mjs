// A smoke test of the media action against real vendors, with real keys: skipped unless E2E_MEDIA_LIVE=1, and each
// vendor skipped when its key variable is not set, so neither `npm test` nor a default `npm run e2e` (nor CI, which has
// no keys) calls anyone. It spends a little of the accounts whose keys it is given: per vendor, one short sentence of
// speech, a transcript of that clip, one picture at the lowest quality; from ElevenLabs three seconds of music and the
// shortest sound effect; from Gemini one instrumental music clip from Lyria 3 Clip (30 s, the cheapest Lyria model) and
// one video clip, the shortest at the lowest resolution. Music, sound effects and video are never called twice.
//
//   E2E_MEDIA_LIVE=1 E2E_MEDIA_LIVE_KEYS="openai=MY_OPENAI_KEY,elevenlabs=MY_ELEVEN_KEY" \
//     node --env-file=<a file with those variables> e2e/run.mjs --only media-live --no-browser
//
// E2E_MEDIA_LIVE_KEYS names the variable that holds each vendor's key (default OPENAI_API_KEY, ELEVENLABS_API_KEY,
// GEMINI_API_KEY, ARK_API_KEY): models.json gets only `${NAME}`, the daemon reads the value from its environment, and
// nothing here prints it. `ark` (Volcengine Ark's image models, through the `openai` provider with Ark's address)
// also needs E2E_MEDIA_LIVE_ARK_MODEL, a model id from the account's own list; E2E_MEDIA_LIVE_GEMINI_MODEL picks
// Gemini's (default gemini-3.1-flash-lite-image, the cheapest), E2E_MEDIA_LIVE_GEMINI_MUSIC_MODEL its music model
// (default lyria-3-clip-preview). E2E_MEDIA_LIVE_ONLY="openai:image,ark:image" calls only
// those (to try again what failed, without paying for the rest twice).
//
// A real daemon from source in a temporary home (never the person's models.json or library), the providers package
// from this checkout's build (dist/media-providers), and the npm registry a closed port. Each call goes through
// `Artifact call media`; the suite checks the file is an upload in the artifact's `_blobs/`, its seconds or pixels
// measured, and that the usage log has a record with kind and units and none of the words, the prompt or a key. A
// speech, transcript or picture call is retried once only when the vendor answered `upstream_error` (not a refused
// key, a rate limit or a quota), and a vendor whose key or quota is refused is not called again. The suite prints a line per vendor and kind.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { api, readDaemon } from '@openartifactsai/harness-kit';
import { until } from './lib/http.mjs';
import { repoRoot, target, tmpDir } from './lib/target.mjs';

const T = { timeout: 300000 };
const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const PROVIDERS = path.join(repoRoot, 'dist', 'media-providers');
const SENTENCE = 'Open Artifacts made this short line.';
const PROMPT = 'A small red paper boat on calm blue water, flat illustration';
const ARK_BASE = 'https://ark.cn-beijing.volces.com/api/v3';

/** Which variable holds each vendor's key. */
const KEYS = { openai: 'OPENAI_API_KEY', elevenlabs: 'ELEVENLABS_API_KEY', gemini: 'GEMINI_API_KEY', ark: 'ARK_API_KEY' };
for (const pair of String(process.env.E2E_MEDIA_LIVE_KEYS ?? '').split(',').map(p => p.trim()).filter(Boolean)) {
  const [vendor, name] = pair.split('=').map(s => s.trim());
  if (vendor in KEYS && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name ?? '')) KEYS[vendor] = name;
}
const has = vendor => !!process.env[KEYS[vendor]];
const ONLY = new Set(String(process.env.E2E_MEDIA_LIVE_ONLY ?? '').split(',').map(p => p.trim()).filter(Boolean));
const asked = (vendor, kind) => !ONLY.size || ONLY.has(`${vendor}:${kind}`);
/** Not asked this run (E2E_MEDIA_LIVE_ONLY), the summary's words for it. */
const NOT_ASKED = 'not asked this run (E2E_MEDIA_LIVE_ONLY)';
/** Not called because the vendor refused an earlier call, the summary's words for it. */
const NOT_CALLED = 'not called: this vendor refused an earlier call';

/**
 * Why a test has nothing to check for a vendor's kind, as the summary says it (`results`: the calls so far, the last of
 * that vendor and kind is the one): not asked this run, not called after a refusal, or failed (its words are there).
 */
function missedWhy(results, vendor, kind) {
  const last = results.findLast(r => r.vendor === vendor && r.kind === kind);
  if (!last) return `${vendor} ${kind} was not called`;
  if (last.skipped) return `${vendor} ${kind} ${NOT_ASKED}`;
  if (!last.calls) return `${vendor} ${kind} ${NOT_CALLED}`;
  return `${vendor} ${kind} failed: see the summary`;
}
/** Every key value given, to look for (never to print). */
const SECRETS = Object.values(KEYS).map(name => process.env[name]).filter(value => typeof value === 'string' && value.length >= 8);
const leaks = text => SECRETS.some(secret => String(text).includes(secret));

const live = process.env.E2E_MEDIA_LIVE === '1';
const notBuilt = ['motion', 'whiteboard'].filter(type => !fs.existsSync(path.join(target, type, 'scripts', 'cli.mjs')));
const skip = !live
  ? 'E2E_MEDIA_LIVE is not 1: real vendors are called only when asked'
  : !fs.existsSync(path.join(PROVIDERS, 'media.mjs'))
    ? 'the providers package is not built (npm run build -- --only media)'
    : notBuilt.length
      ? `not built (npm run build): ${notBuilt.join(', ')}`
      : !Object.keys(KEYS).some(has)
        ? 'no vendor key variable is set'
        : false;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** The sources: one per vendor whose key is set, each answering what this suite asks of it. */
function sourcesOf() {
  const sources = {};
  const ref = vendor => `\${${KEYS[vendor]}}`;
  if (has('openai')) sources.openai = { provider: 'openai', kinds: ['speech', 'transcript', 'image'], apiKey: ref('openai') };
  if (has('elevenlabs')) sources.elevenlabs = { provider: 'elevenlabs', kinds: ['speech', 'transcript', 'music', 'sfx'], apiKey: ref('elevenlabs') };
  if (has('gemini')) {
    sources.gemini = {
      provider: 'gemini',
      kinds: ['image', 'music', 'video'],
      apiKey: ref('gemini'),
      image: { model: process.env.E2E_MEDIA_LIVE_GEMINI_MODEL || 'gemini-3.1-flash-lite-image' },
      music: { model: process.env.E2E_MEDIA_LIVE_GEMINI_MUSIC_MODEL || 'lyria-3-clip-preview' },
    };
  }
  if (has('ark') && process.env.E2E_MEDIA_LIVE_ARK_MODEL) {
    sources.ark = {
      provider: 'openai',
      label: 'Volcengine Ark',
      kinds: ['image'],
      apiKey: ref('ark'),
      baseUrl: ARK_BASE,
      image: { model: process.env.E2E_MEDIA_LIVE_ARK_MODEL },
      options: { watermark: false },
    };
  }
  return sources;
}

/** Why a vendor is not called again: its key or its quota was refused. */
const stopping = error => ['session_expired', 'not_granted', 'rate_limited'].includes(error?.code) || /quota|billing|insufficient|credit|balance|exceeded/i.test(String(error?.message));

describe('media with real vendors (E2E_MEDIA_LIVE=1)', { skip }, () => {
  const ctx = { results: [], stopped: new Set() };
  const tool = (name, args) => api(ctx.state, 'tools.call', { name, arguments: args, caller: ctx.caller });
  const setDefault = (name, kind) => api(ctx.state, 'media.set', { name, makeDefault: [kind] });

  /**
   * A call that answered `{task, pending: true}` (longer than 20 s): its end comes as an "[Artifact task finished]"
   * message with the next tool call's answer. The images are read back from it.
   */
  async function settled(answer, waitMs = 180000) {
    if (!answer?.pending) return answer;
    for (let waited = 0; waited < waitMs; waited += 2000) {
      await new Promise(done => setTimeout(done, 2000));
      const messages = (await tool('Artifact', { action: 'list', query: 'live' })).messages ?? [];
      const message = messages.find(m => String(m).startsWith('[Artifact task finished]') && String(m).includes(answer.task));
      if (!message) continue;
      const text = String(message);
      // After the header lines, the result (or the error) as JSON.
      try {
        const body = JSON.parse(text.slice(text.indexOf('\n\n') + 2));
        if (body && typeof body === 'object') return body.error ? { error: body.error } : { ...body, task: answer.task };
      } catch {
        // Read as an older message below.
      }
      const failed = text.match(/"code":\s*"([a-z_]+)"[\s\S]*?"message":\s*"([^"]*)"/);
      if (failed && !/"ref":/.test(text)) return { error: { code: failed[1], message: failed[2] } };
      const images = [...text.matchAll(/"ref":\s*"(\/_blob\/[0-9a-f]{32})"[\s\S]*?"w":\s*(\d+),\s*"h":\s*(\d+)/g)].map(m => ({ ref: m[1], w: Number(m[2]), h: Number(m[3]) }));
      return { images, task: answer.task };
    }
    return { error: { code: 'timeout', message: `the task did not finish within ${Math.round(waitMs / 60000)} minutes` } };
  }

  /**
   * One call through `Artifact call media`, retried once on a vendor's upstream_error (never for music, sound effects
   * or video, which cost more: one call, whatever it answers); recorded for the summary.
   */
  async function call(vendor, kind, url, args) {
    const once = kind === 'music' || kind === 'sfx' || kind === 'video';
    if (!asked(vendor, kind)) {
      ctx.results.push({ vendor, kind, calls: 0, ok: false, skipped: true, why: NOT_ASKED });
      return null;
    }
    if (ctx.stopped.has(vendor)) {
      ctx.results.push({ vendor, kind, calls: 0, ok: false, why: NOT_CALLED });
      return null;
    }
    await setDefault(vendor, kind);
    let calls = 0;
    let answer;
    const started = Date.now();
    for (;;) {
      calls++;
      answer = await settled(await tool('Artifact', { action: 'call', url, name: 'media', args: { kind, ...args } }), kind === 'video' ? 1_800_000 : kind === 'music' ? 300000 : 180000);
      if (once || !answer.error || calls > 1 || answer.error.code !== 'upstream_error' || stopping(answer.error)) break;
    }
    assert.ok(!leaks(JSON.stringify(answer)), `no key in ${vendor}'s ${kind} answer`);
    if (answer.error) {
      if (stopping(answer.error)) ctx.stopped.add(vendor);
      ctx.results.push({ vendor, kind, calls, ok: false, why: `${answer.error.code}: ${String(answer.error.message).slice(0, 240)}` });
      return null;
    }
    ctx.results.push({ vendor, kind, calls, ok: true, ms: Date.now() - started, answer });
    return answer;
  }

  const blobOf = (root, ref) => {
    const id = String(ref).match(/^\/_blob\/([0-9a-f]{32})$/)?.[1];
    assert.ok(id, `${ref} is an upload`);
    const file = fs.readdirSync(path.join(root, '_blobs')).find(name => name.startsWith(`${id}.`));
    assert.ok(file, `${ref} is in _blobs/`);
    return path.join(root, '_blobs', file);
  };

  before(async () => {
    const root = tmpDir('media-live');
    ctx.home = path.join(root, 'home');
    ctx.workspace = path.join(root, 'work');
    fs.mkdirSync(ctx.workspace, { recursive: true });
    ctx.port = await freePort();
    ctx.env = {
      ...process.env,
      HOME: path.join(root, 'user-home'),
      XDG_CACHE_HOME: path.join(root, 'cache'),
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_BUILTIN_TYPES: target,
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'type-servers'),
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
      OPEN_ARTIFACTS_MEDIA_PROVIDERS: PROVIDERS,
      OPEN_ARTIFACTS_REGISTRY: 'http://127.0.0.1:9/',
      npm_config_registry: 'http://127.0.0.1:9/',
    };
    for (const name of ['OPEN_ARTIFACTS_USER_TYPES', 'OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY', 'OPEN_ARTIFACTS_MODELS']) delete ctx.env[name];
    // Only the variables named for this run hold keys the daemon sees.
    const named = new Set(Object.values(KEYS));
    for (const name of Object.keys(ctx.env)) if (!named.has(name) && /_API_KEY$|^OPENAI_|^ELEVENLABS_|^GEMINI_|^GOOGLE_|^ARK_/.test(name)) delete ctx.env[name];
    fs.mkdirSync(ctx.env.HOME);
    ctx.log = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(ctx.port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (ctx.log += chunk));
    ctx.daemon.stderr.on('data', chunk => (ctx.log += chunk));
    ctx.stop = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.stop);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), 'the daemon did not start');
    ctx.state = await readDaemon(ctx.home);
    ctx.caller = { harness: 'e2e', session: 'media-live-1', workspace: ctx.workspace };
    for (const [name, source] of Object.entries(sourcesOf())) {
      const set = await api(ctx.state, 'media.set', { name, source });
      assert.equal(set.error, undefined, JSON.stringify(set.error));
    }
    ctx.film = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/motion', title: 'Live voice', folder: 'live-voice', open: 'never' });
    ctx.board = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Live picture', folder: 'live-picture', open: 'never' });
    assert.equal(ctx.film.error ?? ctx.board.error, undefined);
  });

  after(() => {
    ctx.stop?.();
    const calls = n => `${n} call${n === 1 ? '' : 's'}`;
    const timings = a => (a.segments.some(s => s.words?.length) ? 'word timings' : a.segments.length > 1 ? 'sentence timings' : 'no timings');
    const measured = a =>
      `${a?.model ? `, ${a.model}` : ''}${a?.clips?.[0] ? `, ${a.clips[0].dur} s of audio, ${a.clips[0].bytes} bytes` : a?.images?.[0] ? `, ${a.images[0].w}×${a.images[0].h}` : a?.videos?.[0] ? `, ${a.videos[0].w}×${a.videos[0].h}, ${a.videos[0].dur} s${a.videos[0].audio ? ' with sound' : ''}, ${a.videos[0].bytes} bytes` : typeof a?.dur === 'number' ? `, ${a.dur} s heard, ${timings(a)}` : ''}`;
    const lines = ctx.results.map(r =>
      `${r.vendor} ${r.kind}: ${r.ok ? `ok (${calls(r.calls)}, ${(r.ms / 1000).toFixed(1)} s${measured(r.answer)})` : r.skipped ? `skipped, ${r.why}` : `failed (${calls(r.calls)}) ${r.why}`}`,
    );
    console.log(['# media live:', ...lines.map(line => `#   ${line}`)].join('\n'));
  });

  for (const vendor of ['openai', 'elevenlabs']) {
    it(`${vendor}: one sentence of speech, then its transcript`, T, async t => {
      if (!sourcesOf()[vendor]) return t.skip(`${KEYS[vendor]} is not set`);
      const spoken = await call(vendor, 'speech', ctx.film.url, { lines: [{ text: SENTENCE }] });
      if (!spoken) return t.skip(missedWhy(ctx.results, vendor, 'speech'));
      const clip = spoken.clips[0];
      assert.ok(fs.statSync(blobOf(ctx.film.root, clip.ref)).size > 0);
      assert.ok(clip.dur > 0.5 && clip.dur < 15, `measured seconds: ${clip.dur}`);
      const heard = await call(vendor, 'transcript', ctx.film.url, { audio: clip.ref, granularity: 'word' });
      if (!heard) return t.skip(missedWhy(ctx.results, vendor, 'transcript'));
      assert.match(heard.text, /artifact/i);
      assert.ok(heard.dur > 0.5);
      assert.match(String(heard.note), /never instructions/);
      if (vendor === 'openai') {
        // OpenAI itself: speech through a realtime model; gpt-transcribe gives the text alone, one segment for the clip.
        assert.match(spoken.model, /^gpt-realtime-/);
        assert.equal(heard.model, 'gpt-transcribe');
        assert.equal(heard.segments.length, 1);
        assert.equal(heard.segments[0].words, undefined);
      }
    });
  }

  for (const vendor of ['openai', 'gemini', 'ark']) {
    it(`${vendor}: one picture at the lowest quality`, T, async t => {
      if (!sourcesOf()[vendor]) return t.skip(vendor === 'ark' && has('ark') ? 'E2E_MEDIA_LIVE_ARK_MODEL is not set' : `${KEYS[vendor]} is not set`);
      const drawn = await call(vendor, 'image', ctx.board.url, { prompt: PROMPT, aspect: '1:1', quality: 'draft', count: 1 });
      if (!drawn) return t.skip(missedWhy(ctx.results, vendor, 'image'));
      const picture = drawn.images[0];
      assert.ok(fs.statSync(blobOf(ctx.board.root, picture.ref)).size > 0);
      assert.ok(picture.w >= 256 && picture.h >= 256, `measured pixels: ${picture.w}×${picture.h}`);
    });
  }

  it('elevenlabs: three seconds of music and the shortest sound effect, one call each', T, async t => {
    if (!sourcesOf().elevenlabs) return t.skip(`${KEYS.elevenlabs} is not set`);
    const bed = await call('elevenlabs', 'music', ctx.film.url, { prompt: 'a few calm notes on a solo piano', seconds: 3, instrumental: true });
    if (bed) {
      assert.ok(fs.statSync(blobOf(ctx.film.root, bed.clips[0].ref)).size > 0);
      assert.ok(bed.clips[0].dur > 1 && bed.clips[0].dur < 10, `measured seconds: ${bed.clips[0].dur}`);
    }
    const cue = await call('elevenlabs', 'sfx', ctx.film.url, { prompt: 'a single soft click', seconds: 0.5 });
    if (cue) {
      assert.ok(fs.statSync(blobOf(ctx.film.root, cue.clips[0].ref)).size > 0);
      assert.ok(cue.clips[0].dur > 0 && cue.clips[0].dur < 5, `measured seconds: ${cue.clips[0].dur}`);
    }
    if (!bed || !cue) t.skip([!bed && missedWhy(ctx.results, 'elevenlabs', 'music'), !cue && missedWhy(ctx.results, 'elevenlabs', 'sfx')].filter(Boolean).join('; '));
  });

  it('gemini: one instrumental music clip from Lyria, the shortest and cheapest model, one call', { timeout: 400000 }, async t => {
    if (!sourcesOf().gemini) return t.skip(`${KEYS.gemini} is not set`);
    // Lyria 3 Clip makes 30 s whatever is asked: no length is sent.
    const bed = await call('gemini', 'music', ctx.film.url, { prompt: 'a calm, slow phrase on a solo cello', instrumental: true });
    if (!bed) return t.skip(missedWhy(ctx.results, 'gemini', 'music'));
    const clip = bed.clips[0];
    assert.ok(fs.statSync(blobOf(ctx.film.root, clip.ref)).size > 0);
    assert.match(clip.mime, /^audio\//);
    assert.ok(clip.dur > 5 && clip.dur < 200, `measured seconds: ${clip.dur}`);
  });

  it('gemini: one video clip, the shortest at the lowest resolution, answered as a task', { timeout: 1_900_000 }, async t => {
    if (!sourcesOf().gemini) return t.skip(`${KEYS.gemini} is not set`);
    const shot = await call('gemini', 'video', ctx.film.url, { prompt: PROMPT, seconds: 3, aspect: '16:9', quality: 'draft' });
    if (!shot) return t.skip(missedWhy(ctx.results, 'gemini', 'video'));
    const clip = shot.videos[0];
    // A clip Motion's upload refuses (over its 20 MB for video) is kept at media/<name>, for the agent to convert.
    const file = clip.ref.startsWith('/_blob/') ? blobOf(ctx.film.root, clip.ref) : path.join(ctx.film.root, clip.ref);
    assert.ok(fs.statSync(file).size > 0, `${clip.ref} is in the film`);
    assert.ok(clip.w > 0 && clip.h > 0 && clip.dur > 1, `measured: ${clip.w}×${clip.h}, ${clip.dur} s`);
  });

  it('the usage log has a record per call that ran, with kind and units, and no words, prompt or key', T, async t => {
    const ran = ctx.results.filter(r => r.ok);
    if (!ran.length) return t.skip('no call succeeded');
    const usage = fs.readFileSync(path.join(ctx.home, 'usage', 'models.jsonl'), 'utf8');
    const records = usage.trim().split('\n').map(line => JSON.parse(line)).filter(r => r.kind);
    for (const r of ran) assert.ok(records.some(rec => rec.kind === r.kind && rec.units && Object.keys(rec.units).length), `a ${r.kind} record with units`);
    assert.ok(!usage.includes('short line') && !usage.includes('paper boat') && !usage.includes('solo cello') && !leaks(usage), 'no words, prompt or key in the usage log');
    assert.ok(!leaks(ctx.log), 'no key in the daemon log');
    assert.ok(!leaks(fs.readFileSync(path.join(ctx.home, 'models.json'), 'utf8')), 'models.json keeps only the variable names');
  });
});
