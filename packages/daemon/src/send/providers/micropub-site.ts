/**
 * A blog or a website that speaks Micropub (https://www.w3.org/TR/micropub/), as a send and a check talk to it: what it
 * says of itself (`q=config`), one request to its endpoint, one file to its media endpoint, one post read back.
 *
 * The token goes to those two addresses and nowhere else. The endpoint is what the person typed; the media endpoint is
 * what the site answers, so one on another host waits until a test has shown it to the person ({@link Site.allowFiles}).
 *
 * What a site answers is text from outside. It decides what a form asks and nothing more, a wrong part of it is left
 * out, and its own sentences are quoted as its own (`The site says: …`).
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  httpAllowance,
  isLoopbackHostName,
  SEND_SITE_KEY,
  SEND_SITE_PROPERTIES,
  sendProviderOf,
  type SendChoice,
  type SendDrafts,
  type SendErrorCode,
  type SendField,
  type SendSiteDescription,
} from '@openartifactsai/protocol';
import { placeName } from '../../person-step.ts';
import { atLeastOne, fieldPart, FIELDS_MOST, labelPart, pictureLimitsOf, videoLimitsOf, type WrongPart } from '../command.ts';
import { SendFailure, type SendContext, type SendDescription } from '../provider.ts';
import { ask, isObject, isThere, objectOf, said, textOf, upstream, UPLOAD_MS, type Answer, type Ask } from './http.ts';

export const micropubInfo = sendProviderOf('micropub')!;

/** Only tests change these. */
export interface MicropubTiming {
  /** How often a post is read back after it was sent, and the pause between, ms: a static site is still building it. */
  sourceTries: number;
  sourceWaitMs: number;
  /** The pause before a new post is asked for again, ms. */
  againMs: number;
}

/** The longest address a site may answer. */
const ADDRESS_LENGTH = 4096;
/** A post read back holds its whole text. */
const POST_BYTES = 16 * 1024 * 1024;
/** How many blogs of one account a form offers. */
const DESTINATIONS_MOST = 100;

const EXTENSIONS: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' };

/** Which property each field of ours fills in; a site that lists the properties it honours has no others. */
const PROPERTY_OF: Readonly<Record<string, (typeof SEND_SITE_PROPERTIES)[number]>> = { digest: 'summary', tags: 'category', cover: 'featured', slug: 'mp-slug', publish: 'post-status' };
export const DESTINATION = 'destination';
/** The fields that are ours: any other is one of the site's own, a property by its name. */
export const isOurField = (name: string): boolean => Object.hasOwn(PROPERTY_OF, name) || name === DESTINATION;
/** Properties a send writes itself, or that mean something to a Micropub server: no field of a site's own can be one. */
const RESERVED = new Set(['type', 'name', 'content', 'summary', 'category', 'featured', 'published', 'updated', 'url', 'uid', 'photo', 'video', 'audio', 'post-status', 'h', 'q', 'action', 'access_token']);

/** The endpoint's address; throws when a token may not be sent there. A query in it stays: some sites need one. */
export function endpointOf(settings: Record<string, string>): URL {
  const text = settings.endpoint?.trim() ?? '';
  const refuse = (message: string): never => {
    throw new SendFailure('invalid_request', message, { data: { field: 'endpoint' } });
  };
  if (!URL.canParse(text)) return refuse('The endpoint address is not an address. Give it as https://….');
  const url = new URL(text);
  if (!safeForToken(url, url)) return refuse('The endpoint address has to be https (plain http only on this computer): the token is sent there.');
  if (url.username || url.password) return refuse('Leave the user name and password out of the endpoint address: the token is what signs in.');
  url.hash = '';
  return url;
}

/** Whether a token may go to an address: encrypted, or to this computer when the endpoint is on it too. */
const safeForToken = (url: URL, endpoint: URL): boolean => url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHostName(url.hostname) && isLoopbackHostName(endpoint.hostname));

/** What a site is called while it has not said so itself. */
export const siteName = (settings: Record<string, string>): string | undefined => {
  const text = settings.endpoint?.trim() ?? '';
  return URL.canParse(text) ? new URL(text).host.replace(/^www\./, '') || undefined : undefined;
};

// ---- what a site says of itself -------------------------------------------------------------------------------------

/** A site's answer to `q=config`, as far as it can be used. */
export interface SiteConfig {
  drafts: SendDrafts;
  /** Where it takes files; absent when it takes none. */
  media?: URL;
  /** The blogs of the account, when there is more than one. */
  destinations: SendChoice[];
  /** Its own description of itself, the wrong parts left out. */
  own: Partial<Omit<SendSiteDescription, 'v'>>;
  /** What was wrong and is left out, for the person who writes it. */
  wrong: string[];
}

/** Reads what a site answered to `q=config`. `endpoint`: what a relative address in it is relative to. */
export function siteConfigOf(answer: Record<string, unknown>, endpoint: URL): SiteConfig {
  const wrong: string[] = [];
  /** One part: what `read` makes of it, or nothing and a line about what is wrong with it. */
  const part = <T>(read: (wrong: WrongPart) => T): T | undefined => {
    try {
      return read((what) => new SendFailure('upstream_error', what));
    } catch (error) {
      if (!(error instanceof SendFailure)) throw error;
      wrong.push(error.message);
      return undefined;
    }
  };
  const own = descriptionPart(answer[SEND_SITE_KEY], part);
  const media = part((wrongPart) => mediaPart(answer['media-endpoint'], endpoint, wrongPart));
  const destinations = destinationsPart(answer.destination);
  const drafts: SendDrafts = own.properties ? (own.properties.includes('post-status') ? 'yes' : 'no') : listsDrafts(answer['post-types']) ? 'yes' : 'unknown';
  return { drafts, ...(media ? { media } : {}), destinations: destinations.length > 1 ? destinations : [], own, wrong };
}

type ReadPart = <T>(read: (wrong: WrongPart) => T) => T | undefined;

function mediaPart(value: unknown, endpoint: URL, wrong: WrongPart): URL | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > ADDRESS_LENGTH || !URL.canParse(value, endpoint)) throw wrong('media-endpoint: a web address.');
  const url = new URL(value, endpoint);
  if (!safeForToken(url, endpoint)) throw wrong('media-endpoint: it has to be https, since the token is sent there.');
  if (url.username || url.password) throw wrong('media-endpoint: no user name and no password in it.');
  url.hash = '';
  return url;
}

function destinationsPart(value: unknown): SendChoice[] {
  return (Array.isArray(value) ? value : []).slice(0, DESTINATIONS_MOST).flatMap((one: unknown): SendChoice[] => {
    if (!isObject(one) || typeof one.uid !== 'string' || !one.uid || one.uid.length > 1000 || /[\u0000-\u001f\u007f]/.test(one.uid)) return [];
    return [{ id: one.uid, label: labelPart(one.name) ?? one.uid.slice(0, 80) }];
  });
}

/** Whether the standard list of post types says that an article can have a status. */
function listsDrafts(value: unknown): boolean {
  return (Array.isArray(value) ? value : []).some((one: unknown) => isObject(one) && one.type === 'article' && Array.isArray(one.properties) && one.properties.includes('post-status'));
}

/** The site's own section, part by part: one that is wrong is left out and makes the site no less usable. */
function descriptionPart(value: unknown, part: ReadPart): SiteConfig['own'] {
  // Of a version this one does not know nothing is known, not even whether the parts mean what they did.
  if (!isObject(value) || value.v !== 1) return {};
  const at = SEND_SITE_KEY;
  const oneOf = <T extends string | boolean>(name: string, values: readonly T[]): T | undefined =>
    value[name] === undefined
      ? undefined
      : part((wrong) => {
          if (!(values as readonly unknown[]).includes(value[name])) throw wrong(`${at}.${name}: ${values.join(' or ')}.`);
          return value[name] as T;
        });
  const given = <T>(name: string, read: (wrong: WrongPart) => T): T | undefined => (value[name] === undefined ? undefined : part(read));
  const label = labelPart(value.label);
  const body = oneOf('body', ['html', 'markdown'] as const);
  const pictures = given('pictures', (wrong) => pictureLimitsOf(value.pictures, `${at}.pictures`, wrong));
  const videos = value.videos === false ? (false as const) : given('videos', (wrong) => videoLimitsOf(value.videos, `${at}.videos`, wrong));
  const titleMax = given('titleMax', (wrong) => atLeastOne(value.titleMax, `${at}.titleMax`, wrong));
  const properties = given('properties', (wrong) => {
    if (!Array.isArray(value.properties)) throw wrong(`${at}.properties: a list of names.`);
    return SEND_SITE_PROPERTIES.filter((name) => (value.properties as unknown[]).includes(name));
  });
  const update = oneOf('update', ['replace', 'none'] as const);
  const idempotency = oneOf('idempotency', [true, false] as const);
  const fields = given('fields', (wrong) => {
    if (!Array.isArray(value.fields) || value.fields.length > FIELDS_MOST) throw wrong(`${at}.fields: a list of up to ${FIELDS_MOST}.`);
    return ownFields(value.fields, `${at}.fields`, part);
  });
  return {
    ...(label ? { label } : {}),
    ...(body ? { body } : {}),
    ...(pictures ? { pictures } : {}),
    ...(videos !== undefined ? { videos } : {}),
    ...(titleMax ? { titleMax } : {}),
    ...(properties ? { properties: [...properties] } : {}),
    ...(update ? { update } : {}),
    ...(idempotency !== undefined ? { idempotency } : {}),
    ...(fields ? { fields } : {}),
  };
}

function ownFields(list: unknown[], at: string, part: ReadPart): SendField[] {
  const fields: SendField[] = [];
  list.forEach((value, i) => {
    const field = part((wrong) => {
      const read = fieldPart(value, `${at}[${i}]`, wrong);
      const name = read.name.toLowerCase();
      if (RESERVED.has(name) || name.startsWith('mp-')) throw wrong(`${at}[${i}].name: ${read.name} is a property that has a meaning already.`);
      if (isOurField(read.name)) throw wrong(`${at}[${i}].name: the form has a field ${read.name} already.`);
      if (fields.some((other) => other.name === read.name)) throw wrong(`${at}[${i}].name: ${read.name} is there twice.`);
      return read;
    });
    if (field) fields.push(field);
  });
  return fields;
}

/** Whether a site honours a property: it does while it does not list those it does. */
export const honours = (config: SiteConfig, property: (typeof SEND_SITE_PROPERTIES)[number]): boolean => config.own.properties?.includes(property) ?? true;

/** What a target takes, from what its site says and the service's defaults. */
export function siteDescription(config: SiteConfig, name: string): SendDescription {
  const { own, destinations, drafts } = config;
  const { videos: usual, ...article } = micropubInfo.article!;
  const videos = own.videos === false ? undefined : (own.videos ?? usual);
  const choice: SendField[] = destinations.length ? [{ name: DESTINATION, label: 'Destination', type: 'choice', choices: destinations, newOnly: true }] : [];
  return {
    label: own.label ?? name,
    // A limit the site leaves out is the usual one, not none: many a server refuses more than that without saying so.
    article: { ...article, pictures: { ...article.pictures, ...own.pictures }, markdown: own.body !== 'html', ...(videos ? { videos } : {}) },
    ...(own.titleMax ? { titleMax: own.titleMax } : {}),
    // Without drafts the switch stays: turned on, it is the person's word that the post may be public.
    fields: [...micropubInfo.fields.filter((field) => field.name === 'publish' || honours(config, PROPERTY_OF[field.name]!)), ...choice, ...(own.fields ?? [])],
    ...(own.update ? { update: own.update } : {}),
    drafts,
  };
}

// ---- requests -------------------------------------------------------------------------------------------------------

/** A post as the site answers it to `q=source`. */
export interface SourcePost {
  properties: Record<string, unknown>;
  /** What tells one state of it from another: {@link versionOf}. */
  version: string;
}

/** How a refusal is said, where the usual words do not fit. */
interface Refusing {
  /** What was asked of the site, in the sentence `<site> refused …`. */
  what: string;
  field?: string;
  fix?: string;
}

/** One site, for one send, test or check. */
export class Site {
  /** What errors call it: the endpoint's host, which is the person's own word for it. */
  readonly host: string;
  readonly endpoint: URL;
  private readonly ctx: SendContext;
  private readonly token: string;

  constructor(ctx: SendContext) {
    this.ctx = ctx;
    this.endpoint = endpointOf(ctx.settings);
    this.host = this.endpoint.host;
    this.token = ctx.secrets.token ?? '';
    // It would not fit into a header, and what says so would quote it.
    if (!/^[\x21-\x7e]+$/.test(this.token)) throw new SendFailure('bad_credentials', 'The token is not one word of letters, digits and signs.', { fix: 'Copy it again, without “Bearer” and without a space.' });
  }

  /** What the site says of itself. Throws when its answer is not one a Micropub endpoint gives. */
  async config(): Promise<SiteConfig> {
    const answer = await this.ask({ query: { q: 'config' } });
    const { status } = answer;
    if (status === 401 || status === 403 || status === 429) throw this.refusal(answer, { what: 'to say what it takes' });
    // The specification has a client take a refusal for "nothing to say", as long as a program answered and not a page.
    const silent = answer.json && status >= 400 && (status < 500 || status === 501);
    if (!answer.ok && !silent && status >= 500 && status !== 501) throw this.refusal(answer, { what: 'to say what it takes' });
    if (!answer.json) {
      throw new SendFailure('invalid_request', `${this.endpoint.origin}${this.endpoint.pathname} is not a Micropub endpoint: it answered ${answer.ok ? 'a page' : `HTTP ${status}`} where JSON is due.`, {
        fix: 'Look up the address of the endpoint: a site names it in its pages as rel="micropub", and it is seldom the front page.',
        data: { field: 'endpoint' },
        log: `${this.host}: q=config: HTTP ${status}, no JSON`,
      });
    }
    const config = siteConfigOf(answer.ok ? answer.body : {}, this.endpoint);
    for (const what of config.wrong) this.ctx.log(`q=config: left out: ${what}`);
    return config;
  }

  /** One request to the endpoint. `as`: another token than the target's, for a check. */
  ask(request: Omit<Ask, 'label' | 'signal' | 'redirected'>, as = this.token): Promise<Answer> {
    return this.request(this.endpoint, request, as, (to) => ({
      message: `${this.host} answers with a redirect${to ? ` to ${to}` : ''}, which is not followed: the token would go along.`,
      fix: to ? 'If that is the endpoint of this site, put that address in the settings of this target.' : 'Check the endpoint address in the settings of this target.',
    }));
  }

  private request(address: URL, request: Omit<Ask, 'label' | 'signal' | 'redirected'>, token: string, redirected: (to: string | undefined) => { message: string; fix: string }): Promise<Answer> {
    return ask(address.href, {
      ...request,
      label: this.host,
      signal: this.ctx.signal,
      headers: { ...request.headers, authorization: `Bearer ${token}` },
      redirected: (to) => {
        const { message, fix } = redirected(to);
        return new SendFailure('upstream_error', message, { fix, data: { field: 'endpoint' } });
      },
    });
  }

  /** The post at an address as the site has it, or null when it does not answer one: it is gone, or this is not asked here. */
  async source(address: string): Promise<SourcePost | null> {
    const answer = await this.ask({ query: { q: 'source', url: address }, maxBytes: POST_BYTES });
    const { status } = answer;
    if (status === 401 || status === 403 || status === 429 || (status >= 500 && status !== 501)) throw this.refusal(answer, { what: 'to show the post' });
    const properties = objectOf(answer.body.properties);
    if (!answer.ok || (properties.name === undefined && properties.content === undefined)) return null;
    return { properties, version: versionOf(properties, this.token) };
  }

  /**
   * Refuses to take files to a host the person has not seen. The token goes along with each, and it is the site that
   * says where: one that was broken into could name any place.
   */
  allowFiles(media: URL): void {
    if (media.host === this.endpoint.host || media.host === this.ctx.mediaHost) return;
    throw new SendFailure('invalid_request', `${this.host} takes its files at ${media.host}. The token would go there too, and no test of this target has shown you that.`, {
      fix: `Test the target in ${placeName('settings', 'Settings → Send targets')}: it says where the files go. If that is right, send again.`,
      data: { field: 'endpoint' },
    });
  }

  /**
   * Uploads one file; its address there. `refused` instead when the site plainly does not take it (its type, its size):
   * for a video that is no reason to stop. A token it does not accept, too many requests and a broken connection throw.
   */
  async upload(media: URL, file: { path: string; mime: string } | { bytes: Uint8Array; mime: string }, name: string, field: string): Promise<{ address: string } | { refused: SendFailure }> {
    const video = file.mime.startsWith('video/');
    const what = video ? 'a video' : field === 'pictures' ? 'a picture' : field === 'cover' ? 'the cover' : 'a picture of the form';
    const form = new FormData();
    const bytes = 'bytes' in file ? file.bytes : await readFile(file.path);
    form.set('file', new Blob([bytes as Uint8Array<ArrayBuffer>], { type: file.mime }), `${name}.${EXTENSIONS[file.mime] ?? 'bin'}`);
    const answer = await this.request(media, { form, timeoutMs: UPLOAD_MS, byStatus: true }, this.token, (to) => ({
      message: `The media endpoint of ${this.host} answers with a redirect${to ? ` to ${to}` : ''}, which is not followed: the token would go along.`,
      fix: 'The site has to name the right address as its media-endpoint.',
    }));
    if (answer.ok) {
      const address = this.addressOf(answer, media);
      if (address) return { address };
      throw new SendFailure('upstream_error', `${this.host} took ${what} but gave no address for it.`, { fix: 'The site has to answer the address of a file in the header Location.', data: { field } });
    }
    const refused = this.refusal(answer, {
      what,
      field,
      ...(answer.status === 413 || answer.status === 400 || answer.status >= 500 ? { fix: `Use a smaller or another ${video ? 'video' : 'picture'}, or raise the largest upload the site takes.` } : {}),
    });
    if (refused.code === 'bad_credentials' || refused.code === 'rate_limited') throw refused;
    return { refused };
  }

  /**
   * Whether a file that an earlier send put here is still served, asked as a reader would, without the token. The address
   * is one the site gave: a name of this computer or a private network is asked only where the site itself is there.
   */
  async serves(address: string, mime: string, media: URL): Promise<boolean> {
    const url = new URL(address);
    const own = url.host === this.endpoint.host || url.host === media.host;
    if (!own && (url.protocol !== 'https:' || httpAllowance(url.hostname) !== 'refused')) return false;
    return isThere(address, mime.split('/')[0]!, { label: this.host, signal: this.ctx.signal });
  }

  /** The address an answer gives in `Location`: a web address without the token in it, or undefined. */
  addressOf(answer: Pick<Answer, 'headers'>, base: URL = this.endpoint): string | undefined {
    return this.webAddress(headerText(answer.headers.get('location')), base);
  }

  /** An address a site gave, whole; undefined for one that is none, or that has the token in it: it would be shown and kept. */
  webAddress(value: unknown, base: URL = this.endpoint): string | undefined {
    if (typeof value !== 'string' || !value.trim() || value.length > ADDRESS_LENGTH || !URL.canParse(value, base)) return undefined;
    const { href, protocol, username, password } = new URL(value, base);
    if (!/^https?:$/.test(protocol) || username || password) return undefined;
    return [this.token, encodeURIComponent(this.token)].some((secret) => href.includes(secret)) ? undefined : href;
  }

  /** The site's own words, marked as such; '' when it has none. */
  words(answer: Pick<Answer, 'body'>): string {
    const words = this.saidBy(answer.body).words;
    return words ? ` The site says: ${words}` : '';
  }

  /** `error` is a code in the specification's answers (`insufficient_scope`), and a sentence in some others. */
  private saidBy(body: Record<string, unknown>): { code?: string; words?: string } {
    const error = said(body.error, [this.token]);
    const code = error && /^[\w.-]{1,80}$/.test(error) ? error : undefined;
    const words = said(textOf(body.error_description) ?? textOf(body.message), [this.token]) ?? (code ? undefined : error);
    return { ...(code ? { code } : {}), ...(words ? { words } : {}) };
  }

  /** What an answer other than success means. */
  refusal(answer: Answer, { what, field, fix }: Refusing): SendFailure {
    const { status, body } = answer;
    const { code: reason, words } = this.saidBy(body);
    const ending = words ? ` The site says: ${words}` : '';
    const make = (code: SendErrorCode, message: string, advice: string | undefined): SendFailure =>
      new SendFailure(code, `${message}${ending}`, {
        ...(advice ? { fix: advice } : {}),
        data: { ...(field ? { field } : {}), ...upstream(reason ?? status, words) },
        log: `${this.host}: HTTP ${status}${reason ? ` ${reason}` : ''}`,
      });
    if (reason === 'insufficient_scope') return make('bad_credentials', `The token does not allow this at ${this.host}.`, 'Use a token that may add and change posts and upload files.');
    if (status === 401 || status === 403) return make('bad_credentials', `${this.host} did not accept the token.`, 'Copy the token again. It has to allow adding and changing posts and uploading files.');
    if (status === 413) return make('too_large', `${this.host} refused ${what}: it is too large (HTTP 413).`, fix);
    if (status === 429) return make('rate_limited', `${this.host} takes no more requests for now.`, 'Try again in a few minutes.');
    if (status >= 500 && status !== 501) return make('upstream_error', `${this.host} refused ${what} with an error of its own (HTTP ${status}).`, fix ?? 'Try again. If it stays, the log of the site says more.');
    return make('invalid_request', `${this.host} refused ${what} (HTTP ${status}).`, fix);
  }

  /** The failure of a new post whose answer does not tell whether it was made. */
  unclear(how: string, log: string, answer: Pick<Answer, 'body'>): SendFailure {
    return new SendFailure('uncertain', `${this.host} ${how}, so the post may have been made all the same.${this.words(answer)}`, { fix: 'Look at the site before you send it again.', log: `${this.host}: ${log}` });
  }
}

/** A header's text: some servers write an address into it as UTF-8, which `fetch` reads one byte a character. */
function headerText(value: string | null): string | undefined {
  if (value === null) return undefined;
  if (!/[\u0080-\u00ff]/.test(value)) return value;
  const text = Buffer.from(value, 'latin1').toString('utf8');
  return text.includes('\ufffd') ? value : text;
}

/** The end of a post's address, which a new title must not change; '' for an address that has no name in it (`?p=12`). */
export function slugIn(address: string): string {
  const url = new URL(address);
  if (url.search) return '';
  const last = url.pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    return decodeURIComponent(last).replace(/\.(?:html?|php|aspx?)$/i, '');
  } catch {
    return '';
  }
}

// ---- telling whether a post was changed -----------------------------------------------------------------------------

const firstText = (value: unknown): string => textOf(Array.isArray(value) ? value[0] : value) ?? '';

/**
 * What tells one state of a post from another, in two parts: when the site says it was last changed, and a hash of its
 * text. Two, since a site changes the first also when someone publishes a draft or changes its tags.
 */
export function versionOf(properties: Record<string, unknown>, token: string): string {
  const updated = firstText(properties.updated);
  const text = createHash('sha256').update(JSON.stringify([properties.name ?? null, properties.summary ?? null, properties.content ?? null])).digest('hex').slice(0, 32);
  return JSON.stringify([updated.length <= 100 && !updated.includes(token) ? updated : '', text]);
}

/** What differs between two versions of a post: its text, or only the time of its last change. */
export function changeBetween(before: string, now: string): 'none' | 'text' | 'other' {
  if (before === now) return 'none';
  const textIn = (version: string): unknown => {
    try {
      return (JSON.parse(version) as unknown[])[1];
    } catch {
      return undefined;
    }
  };
  return textIn(before) === textIn(now) ? 'other' : 'text';
}
