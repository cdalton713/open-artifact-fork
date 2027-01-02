/**
 * Comments written while the server can't be reached, and what was done to others' then: kept (outbox.ts), shown with a
 * note, and sent once it answers, on the doc as it is by then.
 */
import type { AppliedTarget } from '@openartifactsai/editor-kit';
import { useAgentTargets, announce, applyAgentTarget, dropAgentTarget } from '@openartifactsai/editor-kit';
import type { CommentReplyOptions, CommentThread } from '@openartifactsai/runtime';
import { toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { maybeDocClient } from '../app/doc-client.ts';
import { maybeSession } from '../app/session.ts';
import { getDocs, setDocs, useDocs } from '../app/store.ts';
import { cutOff } from '../offline/face.ts';
import { useConnection } from '../offline/connection.ts';
import { parseAnchor, serializeAnchor } from './anchor.ts';
import { aboutFound, foundAgain } from './earlier-version.ts';
import { handOver } from './hand-over.ts';
import { AGENT_KEY } from './mentions.ts';
import { CommentOutbox, type KeptComment, type KeptReply, type OutboxEntry, type OutboxItem, type Sent, indexedDbOutboxStore, outboxText } from './outbox.ts';
import { type Posted, landed, openAgain, takingBack } from './posting.ts';
import { showRefused } from './refused.ts';
import { revealThread } from './reveal.ts';
import { KEPT, docComments, myName, putThread, setActive, setCommentUi, threadById, useCommentUi } from './store.ts';
import { goneTarget } from './target.ts';
import { type ThreadAct, standing, withAct } from './thread-acts.ts';

type Act = Extract<OutboxEntry, { kind: 'act' }>;
type Comments = NonNullable<NonNullable<ReturnType<typeof maybeSession>>['comments']>;

const outbox = new CommentOutbox({ store: indexedDbOutboxStore() });

/** Said by what waits, and as it starts to. */
export const WILL_POST = uiText('Will post when this doc reconnects.');

/** Whose kept comments are whose: the doc and the viewer. */
function outboxScope(): string | null {
  const doc = getDocs().project?.id;
  const viewer = maybeSession()?.viewer.id;
  return doc && viewer ? `${doc}|${viewer}` : null;
}

/** What a reply carries besides its text: who it asks, whom it assigns the thread to, and the key of all its tries. */
export const replyOptions = (to: readonly string[], assignee: string | null, key: string): CommentReplyOptions => ({ ...(to.length ? { to: [...to] } : {}), ...(assignee ? { assignee } : {}), key });

const showAction = (thread: string) => ({
  children: uiText('Show'),
  onClick: () => {
    const found = threadById(thread);
    if (!found) return;
    setDocs({ comments: 'all' });
    void revealThread(found);
  },
});

/** How long an entry with a chosen session waits for the page around the doc to say it can hand things on. */
const OFFER_MS = 3000;

function offered(): Promise<void> {
  if (useAgentTargets.getState().offer) return Promise.resolve();
  return new Promise(done => {
    const timer = setTimeout(() => (stop(), done()), OFFER_MS);
    const stop = useAgentTargets.subscribe(({ offer }) => {
      if (!offer) return;
      clearTimeout(timer);
      stop();
      done();
    });
  });
}

/** Sends a posted entry on to the agent: to whom the person chose for it, or not at all. */
async function handOn(entry: OutboxEntry, thread: CommentThread, to: readonly string[], quiet = false): Promise<void> {
  const { target } = entry;
  let applied: AppliedTarget | null = null;
  if (target) {
    const draft = `kept:${entry.id}`;
    await offered();
    useAgentTargets.setState(({ chosen }) => ({ chosen: { ...chosen, [draft]: target } }));
    const answer = await applyAgentTarget(draft).catch(() => false as const);
    if (!answer) {
      const why = useAgentTargets.getState().failed[draft];
      dropAgentTarget(draft);
      toast.add({ title: uiFormat`Your comment was posted, but it couldn’t be sent to ${target.label}.`, ...(why ? { description: why } : {}), type: 'error', timeout: 0, actionProps: showAction(thread.id) });
      return;
    }
    applied = answer;
  }
  await handOver(thread, to, false, quiet, entry.parts, applied);
}

/** The new comment as it goes out on the doc as it is now; `loose`: what it was on is gone. */
async function placedNow(entry: KeptComment): Promise<{ input: KeptComment['input']; loose: boolean }> {
  const { input, quoted } = entry;
  const anchor = parseAnchor(input.anchor);
  const client = maybeDocClient();
  if (!client || !anchor.tab) return { input, loose: false };
  if (!getDocs().project?.files.some(file => file.id === anchor.tab)) return { input, loose: true };
  const { sync, binding } = await client.tab(anchor.tab);
  // The person's own words land first, then the doc is read as others left it.
  await client.settledWithin();
  sync.reconnected();
  await client.settledWithin();
  if (sync.unreached) throw new TypeError('the tab is not up to date yet');
  if (anchor.kind !== 'words' || !quoted) return { input, loose: goneTarget(anchor, binding.doc, binding.shadow) !== null };
  const found = foundAgain(binding.shadow, quoted, id => client.wroteHere(id));
  if (!found) return { input, loose: true };
  const { text, range } = aboutFound(input.text, found, !!input.to?.includes(AGENT_KEY));
  return { input: range ? { ...input, text, anchor: serializeAnchor({ ...anchor, range }) } : input, loose: !range };
}

/** The messages that kept comments became, so another that says the same is not taken for one of them. */
const written = new Set<string>();

async function sendCreate(comments: Comments, entry: KeptComment, found: Posted | null): Promise<Sent> {
  const { input, loose } = found ? { input: entry.input, loose: false } : await placedNow(entry);
  const thread = found?.thread ?? (await comments.create({ key: entry.id, ...input }));
  const [root] = thread.messages;
  if (root) written.add(root.id);
  return {
    shown: () => {
      putThread(thread);
      if (docComments.store.getState().active === `${KEPT}${entry.id}`) setActive(thread.id);
    },
    after: async () => {
      if (loose) toast.add({ title: uiText('Your comment was posted, but the part of the doc it was on was rewritten or deleted.'), type: 'info', actionProps: showAction(thread.id) });
      await handOn(entry, thread, input.to ?? []);
    },
    ...(root ? { undo: takingBack('create', { thread, message: root }) } : {}),
  };
}

async function sendReply(comments: Comments, entry: KeptReply, found: Posted | null): Promise<Sent> {
  const to = entry.to ?? [];
  const thread = found?.thread ?? (await comments.reply(entry.threadId, entry.text, replyOptions(to, entry.assignee ?? null, entry.key ?? entry.id)));
  const reply = found ?? landed(entry, [thread], myName(), written);
  if (reply) written.add(reply.message.id);
  return {
    shown: () => putThread(thread),
    after: async () => {
      const open = await openForReply(comments, thread, { to, quiet: entry.quiet === true, ...(entry.parts ? { parts: entry.parts } : {}), ...(entry.target ? { target: entry.target } : {}) });
      if (open) await handOn(entry, open, to, entry.quiet === true);
    },
    ...(reply ? { undo: takingBack('reply', reply) } : {}),
  };
}

/** Shows a thread as the server has it. */
function asOnServer(id: string, thread: CommentThread | undefined): void {
  if (thread) putThread(thread);
  else docComments.store.setState(state => ({ threads: state.threads.filter(each => each.id !== id), active: state.active === id ? null : state.active }));
}

async function sendAct(comments: Comments, entry: Act): Promise<Sent | void> {
  const { threadId, text, act, hand } = entry;
  const thread = (await comments.list()).find(each => each.id === threadId);
  const handed = (on: CommentThread): Sent => (hand ? { after: () => handOn(entry, on, hand.to, hand.quiet) } : {});
  const stands = standing(act, text, thread, myName() ?? '');
  if (stands !== 'stands') {
    asOnServer(threadId, thread);
    if (stands === 'overtaken' && act.does === 'edit') showRefused(uiText('Your offline edit to a comment wasn’t posted.'), text, 'comment', '');
    if (stands === 'overtaken' && act.does === 'delete') toast.add({ title: uiText('A comment you deleted was kept because it has a new reply or edit.'), type: 'info', actionProps: showAction(threadId) });
    return thread && handed(thread);
  }
  switch (act.does) {
    case 'edit': {
      const edited = await comments.edit(threadId, act.message, text, act.to?.length ? { to: act.to } : undefined);
      putThread(edited);
      return edited.messages.at(-1)?.id === act.message ? { after: () => handOver(edited, act.to ?? [], true) } : undefined;
    }
    case 'delete':
      await comments.remove(threadId, act.message);
      return;
    case 'resolve': {
      const changed = await comments.setResolved(threadId, act.resolved);
      putThread(changed);
      return handed(changed);
    }
    case 'react':
      putThread(await comments.react(threadId, act.message, act.emoji, act.on));
  }
}

async function send(entry: OutboxEntry): Promise<Sent | void> {
  const comments = maybeSession()?.comments;
  if (!comments) throw new TypeError('comments are not connected yet');
  if (entry.kind === 'act') return sendAct(comments, entry);
  // The host knows the key of an earlier try for a while; what it saved shows for good.
  const found = entry.gone || (entry.tries ?? 0) > 1 ? landed(entry, await comments.list(), myName(), written) : null;
  if (entry.gone) return found ? { undo: takingBack(entry.kind, found) } : undefined;
  return entry.kind === 'create' ? sendCreate(comments, entry, found) : sendReply(comments, entry, found);
}

const ACT_FAILED: Record<Exclude<ThreadAct['does'], 'edit'>, string> = {
  delete: uiText('The comment could not be deleted'),
  resolve: uiText('The comment could not be changed'),
  react: uiText('The reaction could not be saved'),
};

const actFailed = (does: keyof typeof ACT_FAILED, error: unknown): void => void toast.add({ title: ACT_FAILED[does], description: error instanceof Error ? error.message : String(error) });

function refused(entry: OutboxEntry, error: unknown): void {
  if (entry.kind === 'act') {
    if (entry.act.does === 'edit') return void showRefused(uiText('Your offline edit to a comment wasn’t posted.'), entry.text, 'comment', error);
    actFailed(entry.act.does, error);
    void maybeSession()
      ?.comments?.list()
      .then(threads => asOnServer(entry.threadId, threads.find(thread => thread.id === entry.threadId)), () => {});
    return;
  }
  const made = entry.kind === 'create';
  const title = made ? uiText('A comment that waited to be sent could not be saved') : uiText('A reply that waited to be sent could not be saved');
  showRefused(title, outboxText(entry), made ? 'comment' : 'reply', error);
}

let started = false;

/** Starts sending kept comments once the page knows its doc and viewer and has its comments. */
function startOutbox(): boolean {
  if (started) return true;
  if (!maybeSession()?.comments || !outboxScope()) return false;
  started = true;
  void outbox.start({ scope: outboxScope, send, refused, waiting: (_count, kept) => setCommentUi({ kept }) });
  useConnection.subscribe(({ link }, before) => cutOff(before.link.face) && !cutOff(link.face) && outbox.retryNow());
  return true;
}

const keep = (item: OutboxItem, tried = false): Promise<OutboxEntry | null> => (startOutbox() ? outbox.keep(item, tried).catch(() => null) : Promise.resolve(null));

/** Keeps a comment or a reply to send later (`tried`: it was sent, and no answer came); answers whether it is kept. */
export const keepWords = async (item: Exclude<OutboxItem, { kind: 'act' }>, tried: boolean): Promise<boolean> => !!(await keep(item, tried));

/** How a reply goes to the agent: whom it names, "Send to agent" unchecked, and what goes with it. */
export type Handing = { to: readonly string[]; quiet: boolean } & Pick<OutboxItem, 'parts' | 'target'>;

/** Keeps what was done to a thread, which shows at once as if it were; answers whether it is kept. */
export async function keepAct(thread: CommentThread, act: ThreadAct, text = '', handing?: Handing): Promise<boolean> {
  // An edit over one that still waits: one edit, of what the person first saw.
  const over = act.does === 'edit' ? useCommentUi.getState().kept.find((entry): entry is Act => entry.kind === 'act' && entry.act.does === 'edit' && entry.threadId === thread.id && entry.act.message === act.message) : undefined;
  if (over) await outbox.drop(over.id);
  const kept = act.does === 'edit' && over?.act.does === 'edit' ? { ...act, was: over.act.was } : act;
  const { to, quiet, ...sending } = handing ?? {};
  if (!(await keep({ kind: 'act', threadId: thread.id, text, act: kept, ...(to ? { hand: { to: [...to], ...(quiet ? { quiet } : {}) } } : {}), ...sending }))) return false;
  asOnServer(thread.id, withAct(thread, act, text, { kind: 'person', name: myName() ?? 'You' }, new Date().toISOString()) ?? undefined);
  return true;
}

/** Opens a resolved thread for a reply just written in it; `null`: that waits, and sending the reply on with it. */
export const openForReply = (comments: Comments, thread: CommentThread, handing: Handing): Promise<CommentThread | null> =>
  openAgain(thread, {
    open: async () => {
      const open = await comments.setResolved(thread.id, false);
      putThread(open);
      return open;
    },
    keep: () => keepAct(thread, { does: 'resolve', resolved: false, seen: [] }, '', handing),
    refused: error => actFailed('resolve', error),
  });

/** Throws away a comment or a reply that still waits. */
export async function dropKept(id: string): Promise<void> {
  if (await outbox.drop(id)) announce(uiText('Unsent comment discarded.'));
}

/** Whether a kept edit of a message still waits. */
export const useKeptEdit = (thread: string, message: string): boolean =>
  useCommentUi(state => state.kept.some(entry => entry.kind === 'act' && entry.act.does === 'edit' && entry.threadId === thread && entry.act.message === message));

// What an earlier page kept goes out once this page has its doc.
if (typeof window !== 'undefined' && !startOutbox()) {
  const stop = useDocs.subscribe(() => {
    if (startOutbox()) stop();
  });
}
