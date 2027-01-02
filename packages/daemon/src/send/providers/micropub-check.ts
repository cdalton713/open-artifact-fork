/**
 * Tries a site's Micropub endpoint the way a send uses it, for whoever builds it: one thing after the other, what each
 * showed in a sentence. It leaves one post there, whose title says what it is.
 *
 * What a reader without the token sees is part of it: an address the site gave is opened without the token, without
 * following a redirect, and only a bounded part is read (`look`). An address in a private network is not opened, unless
 * the endpoint is in one too: a site must not have this computer look around for it.
 */

import { randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { isPrivateNetworkHostName, sniffImage, sniffVideo, type SendCheckStep } from '@openartifactsai/protocol';
import { SendFailure, type SendContext, type SendExamination } from '../provider.ts';
import { look, pause, UPLOAD_MS, type Answer, type Seen } from './http.ts';
import { Site, slugIn, type MicropubTiming, type SiteConfig, type SourcePost } from './micropub-site.ts';

const TITLE = 'Open Artifacts test post, please delete（测试文章，可以删除）';
const TITLE_AFTER = 'Open Artifacts test post, changed once（测试文章，改过一次）';
/** How much of a page or a file is read. */
const LOOK_BYTES = 2 * 1024 * 1024;

/** A small PNG: a gradient, so that a person who opens the post sees that a picture arrived. */
export function testPicture(width = 320, height = 120): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rows.set([40 + Math.floor((180 * x) / width), 90 + Math.floor((120 * y) / height), 200], y * (width * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const size = Buffer.alloc(13);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  // Eight bits a color, red, green and blue.
  size.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', size), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** A small MP4 (H.264): two blue frames. */
export const testVideo = (): Buffer =>
  Buffer.from(
    'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMIbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAZAAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAld0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAZAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAAAkAAAAAAAkZWR0' +
      'cwAAABxlbHN0AAAAAAAAAAEAAAGQAAAAAAABAAAAAAHPbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAEABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABem1pbmYAAAAUdm' +
      '1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAATpzdGJsAAAAunN0c2QAAAAAAAAAAQAAAKphdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAJABIAAAASAAAAAAAAAABDExh' +
      'dmMgbGlieDI2NAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAMGF2Y0MBQsAK/+EAGGdCwArZBH+fARAAAAMAEAAAAwCg8SJkgAEABWjLg8sgAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAA1wAAAAAAAAAGHN0dHMAAA' +
      'AAAAAAAQAAAAIAAAgAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAIAAAABAAAAHHN0c3oAAAAAAAAAAAAAAAIAAAAhAAAACgAAABRzdGNvAAAAAAAAAAEAAAM4AAAAPXVkdGEAAAA1bWV0YQAA' +
      'AAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAIaWxzdAAAAAhmcmVlAAAAM21kYXQAAAAdZYiEBDxGKAAIb8cAAR2I4AAisycnJ111111114AAAAAGQZo4H+Ng',
    'base64',
  );

/** What a check found of one thing, or that the site does without it. */
type Found = Pick<SendCheckStep, 'state' | 'detail'>;
const pass = (detail: string): Found => ({ state: 'pass', detail });
const without = (detail: string): Found => ({ state: 'unsupported', detail });
const fail = (detail: string): Found => ({ state: 'fail', detail });

const textIn = (value: unknown): string => {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first : '';
};

/** Tries everything in turn. Throws when the check cannot begin, or was stopped; whatever else goes wrong is a step that failed. */
export async function examineSite(ctx: SendContext, { publish, found, left }: SendExamination, timing: MicropubTiming): Promise<void> {
  const site = new Site(ctx);
  /** Runs one step; an error of it is what it found. */
  const step = async (id: SendCheckStep['id'], run: () => Promise<Found>): Promise<boolean> => {
    let outcome: Found;
    try {
      outcome = await run();
    } catch (error) {
      if (!(error instanceof SendFailure) || ctx.signal.aborted) throw error;
      outcome = fail(error.message);
    }
    found({ id, ...outcome });
    return outcome.state === 'pass';
  };

  let config: SiteConfig | undefined;
  await step('config', async () => {
    config = await site.config();
    if (config.wrong.length) return fail(`Parts of its answer to q=config are wrong and are ignored: ${config.wrong.join(' ')}`);
    return pass(`It answers q=config. Files: ${config.media ? config.media.host : 'none'}. Drafts: ${config.drafts === 'unknown' ? 'it does not say' : config.drafts}.`);
  });
  if (!config) return;
  const { drafts, media, own } = config;
  if (media) site.allowFiles(media);
  if (drafts !== 'yes' && !publish) {
    throw new SendFailure('invalid_request', `${site.host} ${drafts === 'no' ? 'keeps no drafts, so the post of this check would be public.' : 'does not say that it keeps drafts, so the post of this check may be public.'}`, {
      fix: 'Run it again with --publish to go on all the same, or have the site keep drafts and say so: post-status in the properties of its description.',
      data: { field: 'publish' },
    });
  }

  const mark = `check-${randomBytes(6).toString('hex')}`;
  const nowhere = `${site.endpoint.origin}/open-artifacts-${mark}`;
  await step('token', async () => {
    // Only ever a change of a post that does not exist: a site that takes any token would make a new post.
    const answer = await site.ask({ json: { action: 'update', url: nowhere, replace: { content: ['Nothing should change.'] } }, byStatus: true }, `wrong-${mark}`);
    if (answer.status === 401 || answer.status === 403) return pass(`It refuses a wrong token (HTTP ${answer.status}).`);
    return fail(answer.ok ? 'It took a request with a wrong token: anyone can post there.' : `It answers HTTP ${answer.status} to a wrong token. Check the token before anything else, and answer 401 or 403.`);
  });

  let picture: string | undefined;
  if (!media) found({ id: 'picture', ...without('It names no media-endpoint, so nothing with a picture can be sent there.') });
  else {
    await step('picture', async () => {
      const outcome = await site.upload(media, { bytes: testPicture(), mime: 'image/png' }, `open-artifacts-${mark}`, 'pictures');
      if ('refused' in outcome) return fail(outcome.refused.message);
      picture = outcome.address;
      const seen = await opened(site, ctx, outcome.address, 'image/*', timing, (file) => sniffImage(file.bytes) !== null);
      return typeof seen === 'string' ? fail(`It took a picture, but ${seen}`) : pass('It took a picture, and anyone can open it.');
    });
  }

  if (!media) found({ id: 'video', ...without('It names no media-endpoint.') });
  else if (own.videos === false) found({ id: 'video', ...without('It says that it takes no videos: the name of a video stands in the text instead.') });
  else {
    await step('video', async () => {
      const outcome = await site.upload(media, { bytes: testVideo(), mime: 'video/mp4' }, `open-artifacts-${mark}`, 'videos');
      if ('refused' in outcome) return without(`It takes no video like this one, so the name of a video stands in the text instead. ${outcome.refused.message}`);
      const seen = await opened(site, ctx, outcome.address, 'video/*', timing, (file) => sniffVideo(file.bytes) !== null);
      return typeof seen === 'string' ? fail(`It took a video, but ${seen}`) : pass('It took a video, and anyone can open it.');
    });
  }

  let post: string | undefined;
  await step('create', async () => {
    const answer = await site.ask({
      json: {
        type: ['h-entry'],
        properties: { name: [TITLE], summary: ['Made by open-artifacts send targets check.'], content: [bodyOf(mark, picture, own.body !== 'html')], ...(drafts === 'no' ? {} : { 'post-status': ['draft'] }) },
      },
      headers: { 'idempotency-key': `"${mark}"` },
      creates: true,
      byStatus: true,
      timeoutMs: UPLOAD_MS,
    });
    if (!answer.ok) return fail(site.refusal(answer, { what: 'the post' }).message);
    post = site.addressOf(answer);
    if (!post) return fail(`It answered HTTP ${answer.status} without the header Location: the address of the post is due there.`);
    left(post);
    return pass(`It made a post${drafts === 'no' ? '' : ', sent as a draft'} (HTTP ${answer.status}).`);
  });

  const shows = post ? await examinePost(site, ctx, post, { mark, config, picture, timing, step }) : true;
  if (!shows) found({ id: 'missing', ...without('It does not answer q=source at all.') });
  else {
    await step('missing', async () => {
      const { ok, status } = await site.ask({ query: { q: 'source', url: nowhere }, byStatus: true });
      return ok ? fail(`It answers HTTP ${status} for a post that does not exist, so a deleted post looks like one that is there. Answer 400 or 404.`) : pass(`It refuses to show a post that does not exist (HTTP ${status}).`);
    });
  }
}

/** What is tried with the post that was made: whether a reader sees the draft, reading it back, changing it. Answers whether it can be read back. */
async function examinePost(
  site: Site,
  ctx: SendContext,
  post: string,
  { mark, config, picture, timing, step }: { mark: string; config: SiteConfig; picture: string | undefined; timing: MicropubTiming; step(id: SendCheckStep['id'], run: () => Promise<Found>): Promise<boolean> },
): Promise<boolean> {
  const markdown = config.own.body !== 'html';
  await step('draft', async () => {
    if (config.drafts === 'no') return without('It says that it keeps no drafts: every post is public at once.');
    const shown = await opened(site, ctx, post, 'text/html', { ...timing, sourceTries: 1 }, (page) => page.bytes.includes(mark));
    return typeof shown === 'string' ? pass('A reader without the token does not see the draft.') : fail('Anyone can read the draft at its address.');
  });

  let read: SourcePost | null = null;
  const reads = await step('source', async () => {
    read = await readBack(site, ctx, post, timing);
    if (!read) return without('It does not answer q=source for the post, so a change made there by hand is not noticed before the next send replaces it.');
    const { name, content, updated } = read.properties;
    if (textIn(name) !== TITLE) return fail('q=source does not answer the title it was sent (properties.name).');
    if (!JSON.stringify(content ?? '').includes(mark)) return fail('q=source does not answer the text it was sent (properties.content).');
    return pass(`It answers the title and the text of the post${textIn(updated) ? '' : ', but not when it was last changed (properties.updated)'}.`);
  });

  let answer: Answer | undefined;
  const changed = await step('update', async () => {
    if (config.own.update === 'none') return without('It says that a post cannot be changed: each send makes a new one.');
    const slug = slugIn(post);
    answer = await site.ask({
      json: { action: 'update', url: post, replace: { name: [TITLE_AFTER], content: [bodyOf(mark, picture, markdown, 'Changed once. 改过一次。')], ...(slug ? { 'mp-slug': [slug] } : {}) } },
      byStatus: true,
      timeoutMs: UPLOAD_MS,
    });
    if (!answer.ok) {
      const { message } = site.refusal(answer, { what: 'a change of the post' });
      // Neither shown nor changed: it does without both, and only has to say so. Its own words stay last, marked as its own.
      return read || answer.status === 401 || answer.status === 403 ? fail(message) : without(`If a post cannot be changed there, say "update": "none". ${message}`);
    }
    const now = reads ? await site.source(site.addressOf(answer) ?? post) : null;
    if (reads && answer.status !== 202 && textIn(now?.properties.name) !== TITLE_AFTER) return fail(`It answered HTTP ${answer.status} to a change, but still answers the old title.`);
    return pass(`It changed the title and the text (HTTP ${answer.status}).`);
  });
  if (!changed) return read !== null;
  await step('address', async () => {
    const moved = site.addressOf(answer!);
    return moved && moved !== post ? fail(`The address changed with the title, to ${moved}: links to the post break.`) : pass('The post kept its address when its title changed.');
  });
  return read !== null;
}

/** The post as the site answers it, asked a few times: a static site is still writing it. */
async function readBack(site: Site, ctx: SendContext, post: string, timing: MicropubTiming): Promise<SourcePost | null> {
  for (let tried = 1; ; tried++) {
    const read = await site.source(post);
    if (read || tried >= timing.sourceTries) return read;
    await pause(timing.sourceWaitMs, ctx.signal, site.host);
  }
}

/** Opens an address as a reader does, a few times while it is not there yet: what was seen when it is `right`, else what is wrong with it. */
async function opened(site: Site, ctx: SendContext, address: string, accept: string, timing: MicropubTiming, right: (seen: Seen) => boolean): Promise<Seen | string> {
  if (isPrivateNetworkHostName(new URL(address).hostname) && !isPrivateNetworkHostName(site.endpoint.hostname)) return 'its address is in a private network, where no reader can open it.';
  for (let tried = 1; ; tried++) {
    const seen = await look(address, { label: new URL(address).host, signal: ctx.signal, accept, maxBytes: LOOK_BYTES }).catch((error: unknown) => {
      if (!(error instanceof SendFailure) || ctx.signal.aborted) throw error;
      return error;
    });
    if (!(seen instanceof SendFailure) && seen.status === 200 && right(seen)) return seen;
    if (tried >= timing.sourceTries) {
      if (seen instanceof SendFailure) return `its address cannot be opened: ${seen.message}`;
      if (seen.status >= 300 && seen.status < 400) return `its address answers with a redirect (HTTP ${seen.status}), which not every reader follows.`;
      return seen.status === 200 ? 'its address shows something else.' : `its address answers HTTP ${seen.status} to a reader.`;
    }
    await pause(timing.sourceWaitMs, ctx.signal, site.host);
  }
}

/** The text of the post: what a doc has that a site may get wrong, and a mark to find it by. */
function bodyOf(mark: string, picture: string | undefined, markdown: boolean, first = 'This post was made to try the endpoint. 这篇文章用来测试接口。'): { html: string; value?: string } {
  const src = picture?.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const html = [
    `<p>${first} (${mark})</p>`,
    ...(src ? [`<figure><img src="${src}" alt="A gradient" width="320" height="120"></figure>`] : []),
    '<h2>Code</h2>',
    '<pre><code class="language-js">const less = 1 &lt; 2;\nconsole.log(`&amp; ${less}`);</code></pre>',
    '<h2>Table 表格</h2>',
    '<table><thead><tr><th>Name</th><th>数量</th></tr></thead><tbody><tr><td>One</td><td>1</td></tr></tbody></table>',
  ].join('\n');
  const value = [
    `${first} (${mark})`,
    ...(picture ? [`![A gradient](${picture.replace(/[()\s]/g, encodeURIComponent)})`] : []),
    '## Code',
    '```js\nconst less = 1 < 2;\nconsole.log(`& ${less}`);\n```',
    '## Table 表格',
    '| Name | 数量 |\n| --- | --- |\n| One | 1 |',
  ].join('\n\n');
  return markdown ? { html, value: `${value}\n` } : { html };
}
