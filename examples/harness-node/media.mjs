/**
 * Making pictures for artifacts with the app's own model (`createHarness({ media })`): each call the daemon sends
 * (`media.create`, kind `image`) goes to an OpenAI-compatible Images endpoint, and the pictures are written into the
 * call's `outDir`.
 *
 *   HARNESS_NODE_IMAGE_URL=https://api.openai.com/v1 HARNESS_NODE_IMAGE_KEY=sk-… HARNESS_NODE_IMAGE_MODEL=gpt-image-1-mini \
 *     node examples/harness-node/main.mjs
 *
 * Without `HARNESS_NODE_IMAGE_URL` and `HARNESS_NODE_IMAGE_MODEL` the host declares no `media` cap and the daemon never
 * asks it. The daemon keeps the person's choice of source, the limits, the usage and storing the pictures in the
 * artifact; the kit moves the files (by path on this computer, by the daemon's one-time addresses otherwise). This only
 * makes the pictures it is asked for.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** `{ image }` for `createHarness({ media })` from the environment, or `undefined` when it names no endpoint. */
export function mediaFromEnv(env = process.env) {
  const baseUrl = env.HARNESS_NODE_IMAGE_URL?.trim();
  const model = env.HARNESS_NODE_IMAGE_MODEL?.trim();
  if (!baseUrl || !model) return undefined;
  return { image: openAiImages({ baseUrl, model, apiKey: env.HARNESS_NODE_IMAGE_KEY?.trim() || undefined }) };
}

/** An error the kit answers with this `data.code` (`rate_limited`, `unavailable`, `unsupported`); others a failed call. */
const refusal = (code, message) => Object.assign(new Error(message), { code });

/** The sizes the Images API takes, by aspect. */
const SIZES = { '1:1': '1024x1024', '3:2': '1536x1024', '16:9': '1536x1024', '2:3': '1024x1536', '9:16': '1024x1536' };

/** Makes pictures from `baseUrl`'s `/images/generations` with `model`. */
export function openAiImages({ baseUrl, model, apiKey }) {
  return {
    caps: { aspects: Object.keys(SIZES), maxCount: 2, transparent: true, models: [model] },
    async run(request, { outDir, onProgress, signal }) {
      if (request.references?.length) throw refusal('unsupported', 'This example makes pictures from words only.');
      const count = Math.min(Math.max(request.count ?? 1, 1), 2);
      onProgress(0, count, 'Asking for the pictures');
      let response;
      try {
        response = await fetch(`${baseUrl.replace(/\/+$/, '')}/images/generations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
          body: JSON.stringify({
            model,
            prompt: request.prompt,
            n: count,
            size: SIZES[request.aspect ?? '1:1'] ?? 'auto',
            ...(request.background === 'transparent' ? { background: 'transparent' } : {}),
            ...(request.quality === 'draft' ? { quality: 'low' } : request.quality === 'high' ? { quality: 'high' } : {}),
          }),
          signal,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        throw refusal('unavailable', `${baseUrl} could not be reached: ${error.message}`);
      }
      if (response.status === 429) throw refusal('rate_limited', `${baseUrl} is rate limiting (HTTP 429).`);
      if (!response.ok) throw refusal(response.status >= 500 ? 'unavailable' : 'error', `${baseUrl} answered HTTP ${response.status}.`);
      const body = await response.json();
      const files = [];
      for (const [i, item] of (body.data ?? []).entries()) {
        if (typeof item?.b64_json !== 'string') continue;
        const name = `image-${i + 1}.png`;
        writeFileSync(join(outDir, name), Buffer.from(item.b64_json, 'base64'));
        files.push({ path: name, mime: 'image/png' });
        onProgress(i + 1, count);
      }
      if (!files.length) throw refusal('error', `${baseUrl} answered no picture.`);
      return { files, model: body.model ?? model, ...(body.data?.[0]?.revised_prompt ? { revisedPrompt: body.data[0].revised_prompt } : {}) };
    },
  };
}
