/**
 * A WeChat Official Account: an article into its drafts, never further. The person publishes it on the account's own
 * site.
 *
 * WeChat keeps none of the text's pictures by address: each goes to `media/uploadimg`, whose answer takes its place in
 * the text (an `<img>`, an SVG's `<image>` or a style's `url(…)`), and the cover becomes a permanent picture of the
 * account, reused while the cover stays the same. Its API wants the token in the address, so no address of a request is
 * ever part of an error or a log line (http.ts).
 *
 * WeChat takes parts of an animated SVG out without a word, so a draft that has one is read back and compared.
 *
 * Answers are HTTP 200 with an `errcode`. A token WeChat refuses is taken again once: a refused request made nothing.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { ARTICLE_PICTURE_SCHEME, isLoopbackHostName, sendLength, sendProviderOf, svgCounts, withPictureAddresses, type SendErrorCode, type SendNote } from '@openartifactsai/protocol';
import { SendFailure, type SendContext, type SendJob, type SendOutcome, type SendPictureFile, type SendProvider } from '../provider.ts';
import { ask, isWebAddress, said, textOf, uncertain, upstream, UPLOAD_MS, type Ask } from './http.ts';

const LABEL = 'WeChat';
const info = sendProviderOf('wechat')!;
/** Where the drafts are: a draft has no address of its own. */
const ACCOUNT_SITE = 'https://mp.weixin.qq.com/';

const AUTHOR_LENGTH = 16;
const DIGEST_LENGTH = 120;
/** The text: under 1 MB of HTML, at most 50,000 characters. */
const CONTENT_BYTES = 1_000_000;
const CONTENT_CHARACTERS = 50_000;
/** About how much longer the text gets for each picture, when its name becomes WeChat's address. */
const ADDRESS_BYTES = 160;
const SOURCE_BYTES = 1024;
/** `media/uploadimg` takes a picture under 1 MB, a permanent one is at most 10 MB, a `thumb` at most 64 KB. */
const PICTURE_BYTES = 1_000_000;
const COVER_BYTES = 10_000_000;
const THUMB_BYTES = 64 * 1024;
const AT_ONCE = 3;

const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp' };

// ---- the token ------------------------------------------------------------------------------------------------------

/** Tokens by account, key and address, in memory only. */
const tokens = new Map<string, { token: string; until: number }>();
/** A token is not used in the last minutes before it ends. */
const TOKEN_EARLY_MS = 5 * 60_000;
/** 40001, 40014 and 42001: the token is no good (any more). */
const TOKEN_REFUSED = new Set([40001, 40014, 42001]);

/** The API's address without a slash at its end; throws when a key may not be sent there. */
function apiBase(settings: Record<string, string>): string {
  const text = settings.apiBase?.trim() || info.settings.find((setting) => setting.name === 'apiBase')!.default!;
  const refuse = (message: string): never => {
    throw new SendFailure('invalid_request', message, { data: { field: 'apiBase' } });
  };
  if (!URL.canParse(text)) return refuse('The API address is not an address. Give it as https://….');
  const url = new URL(text);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHostName(url.hostname))) return refuse('The API address has to be https (plain http only on this computer): the AppSecret is sent there.');
  if (url.username || url.password || url.search || url.hash) return refuse('The API address is a host and at most a path: no user name, no “?” and no “#”.');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

/** One account, for one send or test. */
class Account {
  private readonly ctx: SendContext;
  private readonly base: string;
  private readonly appId: string;
  private readonly secret: string;
  private readonly key: string;
  private asking: Promise<string> | null = null;

  constructor(ctx: SendContext) {
    this.ctx = ctx;
    this.base = apiBase(ctx.settings);
    this.appId = ctx.settings.appId ?? '';
    this.secret = ctx.secrets.appSecret ?? '';
    this.key = createHash('sha256').update(JSON.stringify([this.base, this.appId, this.secret])).digest('hex');
  }

  /** A token that is good now: the kept one, or a new one. */
  token(): Promise<string> {
    const kept = tokens.get(this.key);
    if (kept && kept.until > Date.now()) return Promise.resolve(kept.token);
    this.asking ??= this.ask().finally(() => (this.asking = null));
    return this.asking;
  }

  /**
   * Asks for a token. `stable_token` rather than `token`: it answers the same one until that ends, so nothing else
   * that uses this account's key loses its own.
   */
  async ask(): Promise<string> {
    const answer = await ask(`${this.base}/cgi-bin/stable_token`, { label: LABEL, signal: this.ctx.signal, json: { grant_type: 'client_credential', appid: this.appId, secret: this.secret } });
    const token = textOf(answer.body.access_token);
    if (!token) throw this.failure('stable_token', answer.status, answer.body);
    tokens.set(this.key, { token, until: Date.now() + Number(answer.body.expires_in ?? 0) * 1000 - TOKEN_EARLY_MS });
    return token;
  }

  /** One call; its answer when WeChat took it. Throws {@link Refused} for an `errcode`. */
  async call(path: string, request: Omit<Ask, 'label' | 'signal'>): Promise<Record<string, unknown>> {
    for (let again = false; ; again = true) {
      const token = await this.token();
      const answer = await ask(`${this.base}/cgi-bin/${path}`, { ...request, label: LABEL, signal: this.ctx.signal, query: { ...request.query, access_token: token } });
      const code = Number(answer.body.errcode ?? 0);
      if (answer.ok && code === 0) return answer.body;
      if (TOKEN_REFUSED.has(code)) {
        if (tokens.get(this.key)?.token === token) tokens.delete(this.key);
        if (!again) continue;
      }
      throw this.failure(path, answer.status, answer.body, token);
    }
  }

  private failure(path: string, status: number, body: Record<string, unknown>, token?: string): Refused {
    const code = body.errcode === undefined ? undefined : Number(body.errcode);
    const message = said(body.errmsg, [this.secret, token]);
    return new Refused(code, message, status, `${LABEL}: ${path}: ${code ?? `HTTP ${status}`}${message ? ` ${message}` : ''}`);
  }
}

// ---- what WeChat refuses --------------------------------------------------------------------------------------------

/** Where the account's keys and its IP whitelist are. */
const PLATFORM = 'developers.weixin.qq.com/platform (My business, Official Account)';
const WHITELIST_FIX = `Add it to the IP whitelist (API IP 白名单) at ${PLATFORM}, then try again. A home connection changes its address now and then.`;
const KEYS_FIX = `Copy it again from ${PLATFORM}.`;

/** WeChat's `errcode` as a failure. `field` is a send's field, for a fix in the form. */
const REFUSALS: Record<number, { code: SendErrorCode; message: string; fix?: string; field?: string }> = {
  [-1]: { code: 'upstream_error', message: 'WeChat is busy.', fix: 'Try again in a moment.' },
  40001: { code: 'bad_credentials', message: 'WeChat did not accept the token it gave.', fix: 'Check the AppID and the AppSecret, then test the target.' },
  40005: { code: 'invalid_request', message: 'WeChat did not accept a picture’s type.', fix: 'Use a JPEG or a PNG.', field: 'pictures' },
  40009: { code: 'too_large', message: 'A picture is too large for WeChat.', fix: 'Use a smaller picture.', field: 'pictures' },
  40013: { code: 'bad_credentials', message: 'WeChat does not know this AppID.', fix: KEYS_FIX },
  40125: { code: 'bad_credentials', message: 'WeChat did not accept the AppSecret.', fix: KEYS_FIX },
  40243: { code: 'bad_credentials', message: 'The AppSecret is frozen.', fix: `Unfreeze it at ${PLATFORM}, wait ten minutes and try again.` },
  41039: { code: 'invalid_request', message: 'WeChat did not accept the original link.', fix: 'Correct the link or leave it out.', field: 'sourceUrl' },
  45002: { code: 'too_large', message: 'The text is too long for WeChat.', fix: 'Shorten it, or send it in parts.', field: 'text' },
  45005: { code: 'too_large', message: 'The original link is too long for WeChat.', fix: 'Use a shorter link or leave it out.', field: 'sourceUrl' },
  45003: { code: 'too_large', message: 'The title is too long for WeChat.', fix: 'Shorten the title.', field: 'title' },
  45004: { code: 'too_large', message: 'The summary is too long for WeChat.', fix: 'Shorten the summary.', field: 'digest' },
  45009: { code: 'rate_limited', message: 'This account has used up its calls to WeChat for today.', fix: 'Try again tomorrow.' },
  45011: { code: 'rate_limited', message: 'Too many calls to WeChat in a short time.', fix: 'Try again in a minute.' },
  45166: { code: 'invalid_request', message: 'WeChat did not accept something in the text.', fix: 'Take out what was added last (an embed, an unusual link) and send it again.', field: 'text' },
  48001: { code: 'bad_credentials', message: 'This account may not use WeChat’s API for this.', fix: `See the API permissions at ${PLATFORM}: drafts and pictures have to be allowed. An unverified account may not have them.` },
  48004: { code: 'bad_credentials', message: 'WeChat has blocked this API for the account.', fix: 'Sign in to mp.weixin.qq.com, where WeChat says why.' },
  88000: { code: 'invalid_request', message: 'This account cannot open comments.', fix: 'Turn off “Open comments”.', field: 'comments' },
};
REFUSALS[40014] = REFUSALS[40001]!;
REFUSALS[42001] = REFUSALS[40001]!;
REFUSALS[45001] = REFUSALS[40009]!;

/** The address is not on the whitelist, waits for the administrator, or was refused by them. */
const ADDRESS_REFUSED = new Set([40164, 61004, 89503, 89506, 89507]);

/** The address WeChat saw, out of its sentence (`invalid ip 1.2.3.4 ipv6 ::ffff:1.2.3.4, not in whitelist`). */
function addressIn(message: string | undefined): string | undefined {
  const words = (message ?? '').split(/[^0-9a-fA-F.:]+/).map((word) => word.replace(/^[.:]+(?=\d+\.)|[.]+$/g, ''));
  return words.find((word) => isIP(word) === 4) ?? words.find((word) => isIP(word) === 6);
}

/** An answer with an `errcode` (or no sense), as the failure it means. */
class Refused extends SendFailure {
  readonly errcode: number | undefined;
  constructor(errcode: number | undefined, message: string | undefined, status: number, log: string) {
    const data = upstream(errcode ?? status, message);
    const known = errcode === undefined ? undefined : REFUSALS[errcode];
    if (errcode !== undefined && ADDRESS_REFUSED.has(errcode)) {
      const ip = addressIn(message);
      const here = ip ?? 'This computer’s address';
      const [text, fix] =
        errcode === 40164 || errcode === 61004
          ? [`${here} is not on the account’s IP whitelist.`, WHITELIST_FIX]
          : errcode === 89503
            ? [`${here} waits for the account’s administrator to allow it.`, 'Ask the administrator to confirm it in WeChat, then try again.']
            : [`The account’s administrator refused ${ip ?? 'this computer’s address'}.`, `Ask the administrator, then try again in ${errcode === 89506 ? '24 hours' : 'an hour'}.`];
      super('ip_not_allowed', text, { fix, data: { ...(ip ? { ip } : {}), ...data }, log });
    } else if (known) super(known.code, known.message, { ...(known.fix ? { fix: known.fix } : {}), data: { ...(known.field ? { field: known.field } : {}), ...data }, log });
    else super('upstream_error', `WeChat did not accept it${message ? `: ${message}` : ` (HTTP ${status})`}.`, { data, log });
    this.errcode = errcode;
  }
  /** The same refusal, said of another field of the form. */
  of(field: string, message: string): SendFailure {
    return new SendFailure(this.code, message, { ...(this.fix ? { fix: this.fix } : {}), data: { ...this.data, field }, ...(this.log ? { log: this.log } : {}) });
  }
}

const refusedWith = (error: unknown, code: number): error is Refused => error instanceof Refused && error.errcode === code;

// ---- the job --------------------------------------------------------------------------------------------------------

const text = (value: string | boolean | undefined): string => (typeof value === 'string' ? value.trim() : '');

/** The cover: the one that was chosen, or the first picture of the text that is no formula. */
function coverOf(job: SendJob): SendPictureFile | undefined {
  return job.pictures.cover ?? job.article?.pictures.find(picture => !picture.formula);
}

const tooLarge = (field: string, message: string, limit: number, actual: number, fix: string): SendFailure => new SendFailure('too_large', message, { fix, data: { field, limit, actual } });

function check(job: SendJob): void {
  const { article } = job;
  if (!article) throw new SendFailure('unsupported', 'WeChat takes an article.');
  const long = (field: string, name: string, value: string, limit: number): void => {
    const actual = sendLength(value);
    if (actual > limit) throw tooLarge(field, `The ${name} is ${actual} characters; WeChat takes at most ${limit}.`, limit, actual, `Shorten the ${name}.`);
  };
  if (!job.title.trim()) throw new SendFailure('missing_field', 'Give it a title.', { data: { field: 'title' } });
  long('title', 'title', job.title, info.titleMax!);
  long('author', 'author', text(job.fields.author), AUTHOR_LENGTH);
  long('digest', 'summary', text(job.fields.digest), DIGEST_LENGTH);
  const source = text(job.fields.sourceUrl);
  if (source && !isWebAddress(source)) throw new SendFailure('invalid_request', 'The original link is not a web address.', { fix: 'Give it as https://… or leave it out.', data: { field: 'sourceUrl' } });
  if (Buffer.byteLength(source) > SOURCE_BYTES) throw tooLarge('sourceUrl', 'The original link is too long.', SOURCE_BYTES, Buffer.byteLength(source), 'Use a shorter link or leave it out.');
  if (article.characters > CONTENT_CHARACTERS) {
    throw tooLarge('text', `The text is ${article.characters} characters; WeChat takes at most ${CONTENT_CHARACTERS}.`, CONTENT_CHARACTERS, article.characters, 'Shorten it, or send it in parts (a tab at a time).');
  }
  const bytes = Buffer.byteLength(article.html) + article.html.split(ARTICLE_PICTURE_SCHEME).length * ADDRESS_BYTES;
  if (bytes >= CONTENT_BYTES) throw tooLarge('text', `The text is ${bytes} bytes with its formatting; WeChat takes less than ${CONTENT_BYTES}.`, CONTENT_BYTES, bytes, 'Shorten it, or send it in parts (a tab at a time). Tables take the most room.');
  for (const picture of article.pictures) {
    if (picture.mime !== 'image/png' && picture.mime !== 'image/jpeg') throw new SendFailure('invalid_request', `WeChat takes JPEG and PNG pictures, not ${picture.mime}.`, { data: { field: 'pictures' } });
    if (picture.bytes > PICTURE_BYTES) throw tooLarge('pictures', 'A picture is too large for WeChat.', PICTURE_BYTES, picture.bytes, 'Use a smaller picture.');
  }
  const cover = coverOf(job);
  if (!cover) throw new SendFailure('missing_field', 'WeChat wants a cover, and the text has no picture to use.', { fix: 'Choose a cover.', data: { field: 'cover' } });
  if (!EXTENSIONS[cover.mime]) throw new SendFailure('invalid_request', `A cover is a JPEG, PNG, GIF or BMP, not ${cover.mime}.`, { fix: 'Choose another cover.', data: { field: 'cover' } });
  if (cover.bytes > COVER_BYTES) throw tooLarge('cover', 'The cover is too large for WeChat.', COVER_BYTES, cover.bytes, 'Choose a smaller picture.');
}

// ---- sending --------------------------------------------------------------------------------------------------------

/** A picture as the form WeChat takes it in: a file name with the right ending is part of what it checks. */
async function formOf(picture: SendPictureFile, name: string): Promise<FormData> {
  const form = new FormData();
  form.set('media', new Blob([await readFile(picture.path)], { type: picture.mime }), `${name}.${EXTENSIONS[picture.mime] ?? 'png'}`);
  return form;
}

/**
 * Uploads the pictures, each one once, a few at a time; WeChat's address for each key. One that a send put there before
 * it failed is used again: its address does not end.
 */
async function uploadPictures(pictures: (SendPictureFile & { name: string })[], account: Account, ctx: SendContext): Promise<Map<string, string>> {
  const addresses = new Map<string, string>();
  const distinct = [...new Map(pictures.map((picture) => [picture.key, picture])).values()].filter(({ key, name }) => {
    // Without a fingerprint a picture has its name for a key, which is another one's next time.
    const address = key === name ? undefined : ctx.left?.get(key);
    if (isWebAddress(address)) addresses.set(key, address);
    return !addresses.has(key);
  });
  const had = addresses.size;
  let next = 0;
  let failed = false;
  if (distinct.length) ctx.progress('pictures', 0, distinct.length);
  const worker = async (): Promise<void> => {
    while (!failed && next < distinct.length) {
      const picture = distinct[next++]!;
      try {
        const answer = await account.call('media/uploadimg', { form: await formOf(picture, `picture-${next}`), timeoutMs: UPLOAD_MS });
        if (!isWebAddress(answer.url)) throw new SendFailure('upstream_error', 'WeChat took a picture but gave no address for it.', { fix: 'Try again.' });
        addresses.set(picture.key, answer.url);
        if (picture.key !== picture.name) ctx.left?.put(picture.key, answer.url);
        ctx.progress('pictures', addresses.size - had, distinct.length);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  // Every worker ends before this does: no upload is left running behind a failed send.
  const ended = await Promise.allSettled(Array.from({ length: Math.min(AT_ONCE, distinct.length) }, worker));
  const broken = ended.find((result) => result.status === 'rejected');
  if (broken) throw broken.reason;
  return addresses;
}

/** An address of WeChat's pictures, which it gives with `http:` though they are there with `https:` too. */
const secure = (address: string | undefined): string | undefined => address?.replace(/^http:(?=\/\/mmbiz\.qpic\.cn\/)/, 'https:');

/**
 * The text with WeChat's address for each picture; a picture that has none leaves it. WeChat makes an `<img>` its own,
 * whatever the scheme; the picture of an SVG or a style is loaded as it is written, by a page that is `https:`.
 */
function contentOf(article: NonNullable<SendJob['article']>, addresses: Map<string, string>): { content: string; dropped: number } {
  const byName = new Map(article.pictures.map((picture) => [picture.name, addresses.get(picture.key)]));
  const { html, places } = withPictureAddresses(article.html, (name, tag) => (tag === 'img' ? byName.get(name) : secure(byName.get(name))));
  return { content: html, dropped: places };
}

/**
 * The text with each link as its words and its address, and how many there were. The address may break anywhere:
 * WeChat sets a text to both edges, and a long one would pull the line before it apart.
 */
function withoutLinks(content: string): { content: string; links: number } {
  let links = 0;
  const plain = content.replace(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, address: string, words: string) => {
    links++;
    return words.replace(/<[^>]*>/g, '').trim() === address ? words : `${words} <span style="word-break:break-all">(${address})</span>`;
  });
  return { content: plain, links };
}

/** Puts a cover among the account's permanent pictures; its id there. */
async function uploadCover(cover: SendPictureFile, type: 'image' | 'thumb', account: Account): Promise<string> {
  try {
    // Not `creates`: a second copy of a picture among the account's materials harms nothing.
    const answer = await account.call('material/add_material', { query: { type }, form: await formOf(cover, 'cover'), timeoutMs: UPLOAD_MS });
    const id = textOf(answer.media_id);
    if (id) return id;
  } catch (error) {
    if (refusedWith(error, 40005)) throw error.of('cover', 'WeChat did not accept the cover’s type.');
    if (refusedWith(error, 40009) || refusedWith(error, 45001)) throw error.of('cover', 'The cover is too large for WeChat.');
    throw error;
  }
  throw new SendFailure('upstream_error', 'WeChat took the cover but gave no id for it.', { fix: 'Try again.', data: { field: 'cover' } });
}

const goneFailure = (cause: Refused): SendFailure =>
  new SendFailure('previous_gone', 'The draft from last time is not there any more: it was published or deleted.', { fix: 'Send it as a new draft.', ...(cause.data ? { data: cause.data } : {}), ...(cause.log ? { log: cause.log } : {}) });

/** Whether the draft is there; null when WeChat does not say. */
async function draftExists(id: string, account: Account): Promise<boolean | null> {
  try {
    // Its answer holds the whole text.
    await account.call('draft/get', { json: { media_id: id }, maxBytes: 16 * 1024 * 1024 });
    return true;
  } catch (error) {
    if (refusedWith(error, 40007)) throw goneFailure(error);
    if (error instanceof Refused || (error instanceof SendFailure && error.code === 'upstream_error')) return null;
    throw error;
  }
}

const SVG_PARTS = ['animate', 'animateTransform', 'animateMotion', 'set', 'image'] as const;
/** Another wait than a send's own: the draft is made, and this only looks at it. */
const LOOK_MS = 20_000;

/**
 * What of an animated SVG the draft no longer has, by reading it back. WeChat answers that it took the text, and says
 * nothing of what it took out. The draft is there by now: whatever goes wrong here is a note, never a failure.
 */
async function missingFrom(id: string, content: string, account: Account): Promise<SendNote[]> {
  const sent = svgCounts(content);
  if (!sent.svg) return [];
  try {
    const answer = await account.call('draft/get', { json: { media_id: id }, maxBytes: 16 * 1024 * 1024, timeoutMs: LOOK_MS });
    const kept = (Array.isArray(answer.news_item) ? (answer.news_item[0] as { content?: unknown } | undefined) : undefined)?.content;
    if (typeof kept === 'string') {
      const there = svgCounts(kept);
      return SVG_PARTS.flatMap((part): SendNote[] => (there[part] < sent[part] ? [{ code: 'dropped', what: `SVG ${part} element`, count: sent[part] - there[part] }] : []));
    }
  } catch {
    // Said below.
  }
  return [{ code: 'warning', what: 'The draft could not be read back, so whether WeChat kept its animations is not known.', count: 1 }];
}

async function deliver(job: SendJob, ctx: SendContext): Promise<SendOutcome> {
  check(job);
  const article = job.article!;
  const cover = coverOf(job)!;
  const { previous } = job;
  const account = new Account(ctx);
  ctx.progress('connect');
  await account.token();
  // Said before the pictures go up, not after.
  const seen = previous ? await draftExists(previous.id, account) : null;

  const filled = contentOf(article, await uploadPictures(article.pictures, account, ctx));
  const { dropped } = filled;
  let { content } = filled;
  const bytes = Buffer.byteLength(content);
  if (bytes >= CONTENT_BYTES) throw tooLarge('text', `The text is ${bytes} bytes with its formatting; WeChat takes less than ${CONTENT_BYTES}.`, CONTENT_BYTES, bytes, 'Shorten it, or send it in parts (a tab at a time).');

  // The cover may be a picture of the text too: its id is another thing than that one's address.
  const coverKey = `cover:${cover.key}`;
  const newCover = async (): Promise<string> => {
    const id = await uploadCover(cover, 'image', account);
    ctx.left?.put(coverKey, id);
    return id;
  };
  const kept = previous?.keep?.[cover.key] ?? ctx.left?.get(coverKey);
  if (!kept) ctx.progress('upload');
  let coverId = kept ?? (await newCover());

  let comments = job.fields.comments === true;
  const digest = typeof job.fields.digest === 'string' ? text(job.fields.digest) : [...article.digest].slice(0, DIGEST_LENGTH).join('');
  const articleWith = (thumb: string): Record<string, unknown> => ({
    article_type: 'news',
    title: job.title,
    author: text(job.fields.author),
    digest,
    content,
    content_source_url: text(job.fields.sourceUrl),
    thumb_media_id: thumb,
    need_open_comment: comments ? 1 : 0,
    only_fans_can_comment: comments && job.fields.fansOnly === true ? 1 : 0,
  });
  const write = async (thumb: string): Promise<string> => {
    if (previous) {
      // Not `creates`: the same text put in the same draft twice is the same draft.
      await account.call('draft/update', { json: { media_id: previous.id, index: 0, articles: articleWith(thumb) }, timeoutMs: UPLOAD_MS });
      return previous.id;
    }
    const answer = await account.call('draft/add', { json: { articles: [articleWith(thumb)] }, timeoutMs: UPLOAD_MS, creates: true });
    const id = textOf(answer.media_id);
    if (!id) throw uncertain(LABEL, 'WeChat: draft/add: an answer without media_id');
    return id;
  };

  ctx.progress('create');
  // What to try when WeChat refuses an id (40007). It does not say which one: the draft's, or the cover's.
  const others: (() => Promise<string>)[] = [];
  // A link to an article that is gone makes WeChat refuse the whole text (45166), without saying which one or that it
  // is a link: the text goes once more with the addresses written out. What it says of that first text is kept.
  let unlinked = 0;
  let refusal: unknown;
  // Comments are on by default, and many accounts cannot have them (88000): the text then goes without.
  let uncommented = false;
  if (kept) others.push(newCover);
  if (cover.mime === 'image/jpeg' && cover.bytes <= THUMB_BYTES) others.push(() => uploadCover(cover, 'thumb', account));
  for (;;) {
    try {
      const id = await write(coverId);
      const notes: SendNote[] = [
        ...(dropped ? [{ code: 'dropped', what: 'image', count: dropped } as const] : []),
        ...(unlinked ? [{ code: 'kept_as_text', what: 'link (its address)', count: unlinked } as const] : []),
        ...(await missingFrom(id, content, account)),
        ...(uncommented ? [{ code: 'warning', what: 'Comments are off: this account cannot open them.', count: 1 } as const] : []),
      ];
      return { state: 'draft', remote: { id, url: ACCOUNT_SITE, keep: { [cover.key]: coverId } }, url: ACCOUNT_SITE, ...(notes.length ? { notes } : {}) };
    } catch (error) {
      if (comments && refusedWith(error, 88000)) {
        comments = false;
        uncommented = true;
        continue;
      }
      if (refusedWith(error, 45166)) {
        const plain = withoutLinks(content);
        if (refusal || !plain.links) throw refusal ?? error;
        refusal = error;
        content = plain.content;
        unlinked = plain.links;
        continue;
      }
      if (!refusedWith(error, 40007)) throw error;
      const other = previous && !seen ? undefined : others.shift();
      if (other) coverId = await other();
      else if (previous) throw goneFailure(error);
      else throw error.of('cover', 'WeChat did not accept the cover.');
    }
  }
}

export const wechat: SendProvider = {
  info,
  checkSettings: (settings) => void apiBase(settings),
  check,
  /** Takes a token, which finds the two usual troubles: a wrong key, and an address that is not on the whitelist. */
  async test(ctx) {
    ctx.progress('connect');
    await new Account(ctx).ask();
  },
  deliver,
};
