/**
 * The short section every type's instructions start with (after the host's note): what an agent can generate into
 * the artifact now, one line per kind, a kind with no source included. Built from {@link MediaOffers}, the answer of
 * `media` without `kind`, so the words and the JSON never disagree. Names and what each source can do only: never a
 * key, an address or a vendor's own parameters.
 *
 * What makes a kind first is the offers' `first`: the agent's own tool, which its app has built in (`app`: its line
 * says so, the person's source after it as the fallback); the person's source always (`source`: they pinned it); or a
 * tool of its own if its app has one (`either`: one sentence before the lines says so for those kinds, since only the
 * agent knows its tools). Offers without `first` (not an agent's) read as `either`.
 */

import { MEDIA_KINDS, type MediaFirst, type MediaKind, type MediaKindOffer, type MediaOffers } from '@openartifactsai/protocol';
import { CLIP_BEYOND, CLIP_MADE, CLIP_SHAPES, CLIP_TOOL, clipCapsParts } from './status-clips.ts';

/** Where the section stands: before an artifact's instructions, or a type's read before any artifact. */
export type MediaStatusFor = 'artifact' | 'type';

const SETUP = 'The person can add a source in Settings → Models.';

/** The kinds in the order the section lists them: the type's own (its manifest's `"media"`) first. */
export function mediaStatusOrder(declared: readonly MediaKind[] = []): MediaKind[] {
  const first = declared.filter((kind, i) => MEDIA_KINDS.includes(kind) && declared.indexOf(kind) === i);
  return [...first, ...MEDIA_KINDS.filter((kind) => !first.includes(kind))];
}

/** A list in words, at most `max` items, the rest counted. */
function some(items: readonly string[], max: number): string {
  return items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', ');
}

function speechLine(offer: MediaKindOffer, truncated: boolean): string[] {
  const caps = offer.speech;
  if (!caps) return [];
  const parts: string[] = [];
  const voices = caps.voices ?? [];
  const more = (n: number): string => `${n}${truncated ? '+' : ''} more`;
  const chosen = caps.defaultVoice ? voices.find((v) => v.id === caps.defaultVoice) : undefined;
  if (caps.defaultVoice) {
    const others = voices.filter((v) => v.id !== caps.defaultVoice).length;
    parts.push(`Voice "${chosen?.name ?? caps.defaultVoice}" unless you name another${others ? ` (${more(others)})` : ''}`);
  } else if (voices.length) parts.push(`${voices.length}${truncated ? '+' : ''} voices; name one`);
  if (caps.timestamps === true) parts.push('word timings');
  else if (caps.timestamps === false) parts.push('no word timings');
  if (caps.instructions) parts.push('takes a speaking style');
  return parts;
}

function transcriptLine(offer: MediaKindOffer): string[] {
  const caps = offer.transcript;
  if (!caps) return [];
  const parts: string[] = [];
  if (caps.words === true) parts.push('word timings');
  else if (caps.segments === false) parts.push('text only, no timings');
  else if (caps.words === false) parts.push('sentence timings only');
  if (caps.languages?.length) parts.push(`languages ${some(caps.languages, 6)}`);
  return parts;
}

function imageLine(offer: MediaKindOffer): string[] {
  const caps = offer.image;
  if (!caps) return [];
  const parts: string[] = [];
  const most = caps.maxCount ?? 1;
  parts.push(most > 1 ? `Up to ${most} a call` : 'One a call');
  if (caps.aspects?.length) parts.push(some(caps.aspects, 8));
  if (caps.references) parts.push('takes reference pictures');
  if (caps.transparent) parts.push('transparent background');
  return parts;
}

/** What a source says it can do for one kind, and whether this hour's calls, or its source's of today, are spent. */
function capsOf(kind: MediaKind, offer: MediaKindOffer, truncated: boolean): string[] {
  const parts = kind === 'speech' ? speechLine(offer, truncated) : kind === 'transcript' ? transcriptLine(offer) : kind === 'image' ? imageLine(offer) : clipCapsParts(kind, offer);
  if (offer.day?.limit && offer.day.calls >= offer.day.limit) parts.push(`none left today (${offer.day.limit} a day)`);
  else if (offer.hour.limit && offer.hour.calls >= offer.hour.limit) parts.push(`none left this hour (${offer.hour.limit} an hour)`);
  return parts;
}

/** The tool a kind is made with, in words. */
const TOOL: Record<MediaKind, string> = { speech: 'speech', transcript: 'transcription', image: 'image', ...CLIP_TOOL };
/** What a source may do that an app's own tool often cannot: when to fall back on it. */
const BEYOND: Record<MediaKind, string> = {
  speech: 'a voice the person chose, word timings',
  transcript: 'word timings',
  image: 'reference pictures, a transparent background',
  ...CLIP_BEYOND,
};
/** What a kind makes, in words. */
const MADE: Record<MediaKind, string> = { speech: 'voice-over', transcript: 'transcript', image: 'picture', ...CLIP_MADE };

/**
 * One kind's line. `first` is what makes it first ({@link MediaFirst}; default `either`, whose advice is the sentence
 * before the lines), `app` the title of the agent's app when that has the tool built in.
 */
export function mediaStatusLine(kind: MediaKind, offer: MediaKindOffer | null, truncated = false, first: MediaFirst = 'either', app = 'Your app'): string {
  if (first === 'app') {
    const own = `your own ${TOOL[kind]} tool first (${app} has it built in: no extra cost to the person), then upload the file`;
    if (!offer) return `- ${kind}: ${own}. No source is set up to fall back on.`;
    if (!offer.available) return `- ${kind}: ${own}. The fallback, ${offer.source}, is not available now.`;
    const parts = capsOf(kind, offer, truncated);
    return `- ${kind}: ${own}. Call media only for what it cannot do (${BEYOND[kind]}), when it fails or its quota is spent: ${offer.source}.${parts.length ? ` ${parts.join('; ')}.` : ''}`;
  }
  if (!offer) return `- ${kind}: not set up. ${SETUP}`;
  const always = first === 'source' ? `always ${offer.source} (the person wants every ${MADE[kind]} from it, not from your own tool)` : offer.source;
  if (!offer.available) return `- ${kind}: ${always}, not available now. The person can check it in Settings → Models.`;
  const parts = capsOf(kind, offer, truncated);
  return `- ${kind}: ${always}.${parts.length ? ` ${parts.join('; ')}.` : ''}`;
}

/** Each kind's arguments, as short as a call needs them. */
const SHAPES: Record<MediaKind, string> = {
  speech: '{kind: "speech", lines: [{text}], voice?}',
  transcript: '{kind: "transcript", audio: "/_blob/<id>"}',
  image: '{kind: "image", prompt, aspect?, count?, references?}',
  ...CLIP_SHAPES,
};

/** How to call: the shapes of the kinds that can be asked now (a type lists its actions apart; this one is the daemon's). */
function howLine(offers: MediaOffers, order: readonly MediaKind[]): string {
  const ready = order.filter((kind) => offers[kind]?.available);
  const call = 'Artifact {action: "call", url, name: "media", args';
  if (!ready.length) return `${call}: {kind, …}} once a source is set up.`;
  return `${call}} with args one of ${ready.map((kind) => SHAPES[kind]).join(' · ')}; the files come back as the artifact's uploads.`;
}

/** A list in words: `a`, `a or b`, `a, b or c`. */
const either = (items: readonly string[]): string => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`);

/** What `upload` is given with a file the app's own tool made, so how it was made is kept (and redone by the agent). */
const PROVENANCE = 'adding provenance: {kind, app: true, request: {prompt} or {text}}';

/**
 * The sentence on the agent's own tools: for the kinds only the agent can tell (`either`), use one its app has built
 * in first; for kinds its app declares (`app`), how the file goes in. Null when every kind is the person's source.
 */
function ownLine(order: readonly MediaKind[], first: (kind: MediaKind) => MediaFirst): string | null {
  const unknown = order.filter((kind) => first(kind) === 'either');
  if (unknown.length) {
    return `If your app has its own tool for ${either(unknown)} (built into the app, not an API billed per call), use it first and store the file with upload, ${PROVENANCE}; else call media.`;
  }
  return order.some((kind) => first(kind) === 'app') ? `Store a file your own tool made with upload, ${PROVENANCE}.` : null;
}

/** The whole section: a heading, how to call, the agent's own tools, and a line per kind in `order`. */
export function mediaStatusText(offers: MediaOffers, options: { order?: readonly MediaKind[]; for?: MediaStatusFor } = {}): string {
  const order = mediaStatusOrder(options.order);
  const truncated = !!offers.note;
  const how = howLine(offers, order);
  const first = (kind: MediaKind): MediaFirst => offers.first?.[kind] ?? 'either';
  const head =
    options.for === 'type' ? ['# What an artifact of this type can generate', `Once one exists: ${how}`] : ['# What you can generate into this artifact', how];
  const own = ownLine(order, first);
  const app = offers.app?.title ?? 'Your app';
  return [...head, ...(own ? [own] : []), ...order.map((kind) => mediaStatusLine(kind, offers[kind], truncated, first(kind), app))].join('\n');
}
