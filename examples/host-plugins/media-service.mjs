/**
 * media-service: the site's own speech and pictures, made by your own media service, at the site's cost; and a short
 * sound effect made right here, to show the shape of a kind of its own.
 *
 * A page or an editor on the site asks for media (`use("media")`, the consent dialog first). For the kinds this plugin
 * makes (`speech`, `image` and `sfx` here), the site hands the call to it instead of the viewer's own key: the plugin
 * posts speech and pictures to `url` with `token` as a bearer token, and answers the files the service sends back; a
 * sound effect it makes itself, a soft chime synthesized as a WAV file (a stand-in: a real site would post it too). The site stores them as the
 * artifact's uploads, counts each artifact's calls against `perHour`, and keeps an audit line per call. Viewers' keys
 * are never given to it. A kind it does not make (a transcript here), or a request it cannot make, goes to the viewer's
 * own key, where the site lets viewers use one (`OA_MEDIA`).
 *
 * The service gets one JSON body per call:
 *   { request, artifact: { id, title }, from: { name, role }, inputs: [{ name, mime, base64 }] }
 * `request` is the call as a computer's command source gets it (`kind`, `lines` or `prompt`, `voice`, `format`, …).
 * It answers 200 with what it made, as a command source's `result` does, each file's bytes as base64:
 *   { files: [{ mime, base64 }], model?, voice?, revisedPrompt? }
 * Anything else fails the call; the page is told it failed, not what the service said.
 *
 * Music and sound effects answer one file per clip, numbered `n` from 1 (`count` asks for more than one). The site
 * measures each file's seconds from its own bytes. A site never makes video, so a plugin does not offer it.
 *
 * Imports nothing.
 */

/** Bytes as base64 (no Buffer: the same code runs on a Worker). */
function toBase64(bytes) {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** base64 as bytes. */
function fromBase64(text) {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at++) bytes[at] = raw.charCodeAt(at);
  return bytes;
}

/**
 * A soft chime, `seconds` long: a 16-bit mono WAV file at 22.05 kHz, a sine that fades out. `n` raises the pitch a
 * little, so takes sound different.
 */
function chimeWav(seconds, n) {
  const rate = 22050;
  const samples = Math.round(seconds * rate);
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (at, text) => {
    for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples * 2, true);
  const pitch = 660 * 2 ** ((n - 1) / 12);
  for (let i = 0; i < samples; i++) {
    const fade = 1 - i / samples;
    view.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * pitch * i) / rate) * fade * fade * 12000), true);
  }
  return bytes;
}

/** The seconds a chime is made for (0.2 to 3 s; 1 s when not asked). */
const chimeSeconds = (asked) => Math.min(3, Math.max(0.2, typeof asked === 'number' ? asked : 1));

/** A string field of the service's answer, when it gave one. */
const textOf = (value) => (typeof value === 'string' && value ? value : undefined);

export default {
  id: 'media-service',
  apiVersion: 1,
  name: 'Media service',
  version: '1.0.0',
  config: {
    url: { type: 'string', required: true, description: "Your media service's https address the calls are posted to." },
    token: { type: 'secret', required: true, description: 'Sent as a bearer token with each call.' },
  },
  validate(c) {
    let url;
    try {
      url = new URL(c.url);
    } catch {
      return 'url is an https address.';
    }
    if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return 'url is an https address.';
    return undefined;
  },
  media: {
    label: 'Our media service',
    kinds: ['speech', 'image', 'sfx'],
    // What it can do: a request beyond it (a wav, a picture from references, a seamless loop) goes to the viewer's
    // own key.
    speech: { formats: ['mp3'] },
    image: { references: false, maxCount: 1 },
    sfx: { loop: false, seconds: { min: 0.2, max: 3 }, maxCount: 2 },
    // Each artifact's calls in an hour, per kind (the site counts them); a kind not named keeps the site's default
    // (music 10, the others 30).
    perHour: { speech: 60, image: 20 },
    timeoutSeconds: 120,
    async create({ artifact, from, request, inputs }, ctx) {
      if (request.kind === 'sfx') {
        const seconds = chimeSeconds(request.seconds);
        const files = [];
        for (let n = 1; n <= (request.count ?? 1); n++) files.push({ mime: 'audio/wav', bytes: chimeWav(seconds, n), n });
        return { files, model: 'chime' };
      }
      const response = await ctx.fetch(ctx.config.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${ctx.config.token}` },
        body: JSON.stringify({
          request,
          artifact: { id: artifact.id, title: artifact.title },
          from: { name: from.name, role: from.role },
          inputs: inputs.map((input) => ({ name: input.name, mime: input.mime, base64: toBase64(input.bytes) })),
        }),
        signal: ctx.signal,
      });
      if (!response.ok) throw new Error(`the media service answered ${response.status}`);
      const answer = await response.json();
      const files = Array.isArray(answer?.files) ? answer.files : [];
      if (!files.length) throw new Error('the media service made nothing');
      return {
        files: files.map((file) => ({ mime: String(file.mime), bytes: fromBase64(String(file.base64)) })),
        ...(textOf(answer.model) ? { model: answer.model } : {}),
        ...(textOf(answer.voice) ? { voice: answer.voice } : {}),
        ...(textOf(answer.revisedPrompt) ? { revisedPrompt: answer.revisedPrompt } : {}),
      };
    },
  },
};
