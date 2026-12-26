/**
 * The comments of a copy of someone else's artifact, as this person may send them: a computer's page knows its person by
 * the name of their account there, and lets them do to every comment what only the artifact's owner may do on the site.
 * So before both sides are joined, this computer's `comments.json` is made what the person could have written there:
 *
 * - what a person wrote here (a message, a reaction, a thread they resolved) has the name the site knows them by;
 * - other people's messages, and their agents', are as they were: only the reactions to them may differ;
 * - what other people deleted there does not come back with a change made here.
 *
 * A thread that was moved or deleted here goes to the site as the page would send it. Where the site does not take that
 * ({@link TheirsOptions.strict}), it stays as the site has it.
 *
 * Pure: the same three files give the same one, so a sync that is repeated joins the same.
 */

import { encode, isObject, own, ownText, parseObject, same, withKeys, type JsonObject } from './merge/json.ts';

/** The person, as the site knows them (`LinkHello.user`). */
export interface OnSite {
  id: string;
  name: string;
}

export interface TheirsOptions {
  /** What both sides last agreed on; absent when there is none, or it is not kept any more. */
  base?: Uint8Array | undefined;
  here: Uint8Array | undefined;
  site?: Uint8Array | undefined;
  me: OnSite;
  /** Other people's threads are neither moved nor deleted, and their agents' marks on them stay. */
  strict?: boolean;
  /**
   * What both sides agreed on is not kept any more: a message the site does not have is this person's only when it has the
   * name this computer's pages give them, else somebody else's that is gone there.
   */
  lost?: { localName: string };
}

const listOf = (value: unknown, key: string): JsonObject[] => {
  const list = own(value, key);
  return Array.isArray(list) ? list.filter(isObject) : [];
};
const threadsOf = (file: JsonObject | undefined): JsonObject[] => listOf(file, 'threads');
const messagesOf = (thread: JsonObject | undefined): JsonObject[] => listOf(thread, 'messages');
const byId = (list: readonly JsonObject[]): Map<string, JsonObject> => new Map(list.flatMap((item) => (ownText(item, 'id') === undefined ? [] : [[item.id as string, item] as const])));
const isAgent = (author: unknown): boolean => own(author, 'kind') === 'agent';

/** Whether the site's file has the author as this person: by their name there, and by their id where it says one. */
export function isMine(author: unknown, me: OnSite): boolean {
  if (!isObject(author) || isAgent(author) || ownText(author, 'name') !== me.name) return false;
  const principal = own(author, 'principal');
  return principal === undefined || principal === me.id;
}

/** A person's mark made here, under their name on the site. */
const asMe = (author: unknown, me: OnSite): JsonObject => ({ kind: 'user', name: me.name, ...(own(author, 'principal') === undefined ? {} : { principal: me.id }) });

const reactionKey = (reaction: JsonObject): string => JSON.stringify([own(reaction, 'emoji') ?? '', own(own(reaction, 'author'), 'kind') ?? '', own(own(reaction, 'author'), 'name') ?? '']);

/** The reactions to a message: everybody else's as they were, and this person's as they are here. */
function reactions(known: JsonObject | undefined, here: JsonObject, me: OnSite): JsonObject[] | undefined {
  const before = new Map(listOf(known, 'reactions').map((reaction) => [reactionKey(reaction), reaction]));
  const now = new Map(listOf(here, 'reactions').map((reaction) => {
    const mine = before.has(reactionKey(reaction)) || isAgent(reaction.author) ? reaction : { ...reaction, author: asMe(reaction.author, me) };
    return [reactionKey(mine), before.get(reactionKey(mine)) ?? mine] as const;
  }));
  const out = [...before].filter(([key, reaction]) => now.has(key) || !isMine(reaction.author, me)).map(([, reaction]) => reaction);
  for (const [key, reaction] of now) if (!before.has(key)) out.push(reaction);
  return out.length || Array.isArray(own(here, 'reactions')) ? out : undefined;
}

/** A message as it goes to the site: `known` is what the site had of it, `undefined` for one written here since. */
function message(known: JsonObject | undefined, here: JsonObject, me: OnSite, strict: boolean): JsonObject {
  const kept = { reactions: reactions(known, here, me) };
  if (known ? !isMine(known.author, me) : isAgent(here.author)) return withKeys(known ?? here, kept);
  // Of a message the site has, its author changes the words and whom they ask.
  if (known && strict) return withKeys(known, { ...kept, text: own(here, 'text'), to: own(here, 'to'), editedAt: own(here, 'editedAt') });
  const author = known && isObject(known.author) ? known.author : asMe(here.author, me);
  // The person may be named in their own message: they took the thread on, or asked themselves.
  const [was, name] = [ownText(here.author, 'name'), ownText(author, 'name')];
  const renamed = (one: unknown): unknown => (was !== undefined && one === was ? name : one);
  const to = own(here, 'to');
  return withKeys(here, { ...kept, author, assignee: renamed(own(here, 'assignee')), to: Array.isArray(to) ? to.map(renamed) : to });
}

/** What a page changes of a thread it moves, and what an agent's work leaves on one. */
const PLACE_AND_MARKS = ['anchor', 'label', 'detail', 'location', 'agent', 'delivery'];

/** This computer's `comments.json` as it is joined; the same bytes when nothing of it is to change. */
export function commentsAsTheirs({ base, here, site, me, strict = false, lost }: TheirsOptions): Uint8Array | undefined {
  const [was, mine, there] = [base, here, site].map(parseObject) as [JsonObject | undefined, JsonObject | undefined, JsonObject | undefined];
  // A file nobody can read holds no comments: the join leaves the site's.
  if (!mine) return here;
  const [wasThreads, siteThreads] = [byId(threadsOf(was)), byId(threadsOf(there))];
  const [wasMessages, siteMessages] = [threadsOf(was), threadsOf(there)].map((threads) => byId(threads.flatMap(messagesOf))) as [Map<string, JsonObject>, Map<string, JsonObject>];
  const known = (id: string | undefined): JsonObject | undefined => (id === undefined ? undefined : (wasMessages.get(id) ?? siteMessages.get(id)));
  const isOthers = (one: JsonObject | undefined): boolean => !!one && !isMine(one.author, me);
  /** Somebody else's that is not on the site any more: they, or the owner, deleted it. */
  const isGone = (one: JsonObject, earlier: JsonObject | undefined): boolean => {
    if ((site && !there) || siteMessages.has(String(one.id))) return false;
    if (earlier) return isOthers(earlier);
    return !!lost && isOthers(one) && !isAgent(one.author) && own(one.author, 'principal') !== 'local' && own(one.author, 'name') !== lost.localName;
  };

  const threads: JsonObject[] = [];
  for (const thread of threadsOf(mine)) {
    const before = wasThreads.get(String(thread.id)) ?? siteThreads.get(String(thread.id));
    const messages = messagesOf(thread).flatMap((one) => {
      const earlier = known(ownText(one, 'id'));
      return isGone(one, earlier) ? [] : [message(earlier, one, me, strict)];
    });
    if (strict && before) {
      const have = byId(messages);
      const deleted = messagesOf(before).filter((one) => !have.has(String(one.id)) && isOthers(one) && siteMessages.has(String(one.id)));
      if (deleted.length) {
        const order = [...byId(messagesOf(before)).keys()];
        const place = (one: JsonObject): number => (order.includes(String(one.id)) ? order.indexOf(String(one.id)) : order.length);
        messages.push(...deleted);
        messages.sort((a, b) => place(a) - place(b));
      }
    }
    if (!messages.length && messagesOf(thread).length) continue;
    const resolver = own(thread, 'resolvedBy');
    const patch: JsonObject = { messages };
    if (isObject(resolver) && !isAgent(resolver) && !same(resolver, own(before, 'resolvedBy'))) patch.resolvedBy = asMe(resolver, me);
    if (strict && before && isOthers(messagesOf(before)[0])) for (const key of PLACE_AND_MARKS) patch[key] = own(before, key);
    threads.push(withKeys(thread, patch));
  }
  if (strict) {
    const have = byId(threads);
    for (const [id, thread] of wasThreads) if (!have.has(id) && siteThreads.has(id) && isOthers(messagesOf(thread)[0])) threads.push(thread);
  }
  const out = { ...mine, threads };
  return same(out, mine) ? here : encode(`${JSON.stringify(out, null, 2)}\n`);
}

/** The ids of this person's messages in a `comments.json`, by the name the site knows them by. */
export function messagesIn(file: Uint8Array | undefined, me: OnSite): string[] {
  return threadsOf(parseObject(file)).flatMap(messagesOf).flatMap((one) => (isMine(one.author, me) && ownText(one, 'id') !== undefined ? [one.id as string] : []));
}
