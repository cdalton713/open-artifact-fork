import type { WakeStatus } from '@openartifactsai/protocol';
import type { Author, CommentMessage, Thread, ThreadAgentState } from './page-values.ts';

/** A pin's position relative to an element, produced by anchorFor and domAnchor. */
export interface PageElementAnchor {
  path: string;
  x: number;
  y: number;
  /** The element's tag and a print of its words: the pin follows them when the page around them changes. */
  words?: { tag: string; print?: string };
  /** The part of the element a person drew a box around, as shares of its box: left, top, right, bottom. */
  area?: [number, number, number, number];
  /** The words a person selected in the element, and how far into its text they start. */
  quote?: { text: string; start: number };
  /** On the page itself: the screen it showed, for a page that swaps what it shows. */
  screen?: { view?: string; heading?: string; item?: string };
}

export interface PagePoint {
  x: number;
  y: number;
}
type PinPosition = PagePoint | Element | null;
type Opened = { opened: boolean };
type MessageId = { threadId: string; commentId: string };

export interface PageThreadPin {
  id: string;
  anchor: unknown;
  resolved: boolean;
  active: boolean;
}

/** What comments.list() exposes to this viewer. Author identity depends on the viewer's grants. */
export interface PageCommentThread extends Pick<Thread, 'id' | 'label' | 'createdAt' | 'updatedAt' | 'status'> {
  anchor: unknown;
  resolved: boolean;
  agent: ThreadAgentState | null;
  messages: (Pick<CommentMessage, 'id' | 'text' | 'at'> & { author: Author & { principal?: string; mine?: true } })[];
}

export interface PageCommentSend {
  threadId?: string;
  /** Reuse this key after a lost answer to recover the same submission. */
  operation?: string;
  anchor?: unknown;
  text?: string;
  label?: string;
  detail?: string;
}

export interface PageCommentDecision {
  handled?: boolean;
  reply?: string;
}
export type PageCommentListener = (payload: PageCommentSend) => void | PageCommentDecision | Promise<void | PageCommentDecision>;

export interface PageAnchorDraft {
  id: string;
  anchor: string;
  /** False while the author has set this draft aside. */
  open: boolean;
}

export interface PageAnchorGroup {
  group: true;
  /** The threads and drafts at this spot that the page knows about. */
  ids: string[];
  whole?: true;
}

export interface FrameAnchorCallbacks {
  pinsOutsideMode?: boolean;
  mode?(on: boolean): void;
  threads?(pins: PageThreadPin[]): void;
  /** Current drafts at string anchors, without their text. */
  drafts?(drafts: PageAnchorDraft[]): void;
  /** Thread ids after a comment or reply is saved through this view. */
  posted?(threadIds: string[]): void;
  reveal?(id: string, group?: PageAnchorGroup): void;
  composing?(open: boolean | null): void;
  move?(threadId: string, documentPoint: PagePoint): PageAnchorMove | null | void | Promise<PageAnchorMove | null | void>;
}
export interface PageAnchorMove {
  anchor: string;
  label?: string;
  detail?: string;
}

export interface PageAnchorController {
  compose(anchor: unknown, at?: PinPosition, options?: { label?: string; detail?: string; area?: boolean }): Promise<Opened>;
  /** Open a thread or resume one of the drafts reported to this controller. */
  open(id: string, at?: PinPosition): Promise<Opened>;
  placed(positions: Readonly<Record<string, PinPosition>>): void;
  domAnchor(element: Element, event?: MouseEvent): PageElementAnchor;
  exitMode(): void;
  release(): void;
  readonly areas: undefined;
}

/** Whether what a page sends to the agent can be sent, and whether anybody is there to take it. */
export interface PageAgentStatus {
  /** What `canSendToAgent()` answers. */
  send: 'available' | 'no_session' | 'off' | 'writers_only';
  /** The session that owns the artifact: connected, not connected, or there is none. */
  session: 'online' | 'offline' | 'none';
  /** True when what is sent now starts a turn in that session or reaches the one it runs; false: it is saved and waits. */
  listening: boolean;
  name: string | null;
  /** How many of what pages sent still wait to be taken, where the host can tell. */
  waiting?: number;
}

export interface FrameComments {
  openComposer(options?: { element?: Element }): Promise<Opened>;
  anchorFor(element: Element): PageElementAnchor;
  create(options: { anchor?: unknown; text: string; label?: string }): Promise<MessageId>;
  reply(threadId: string, text: string): Promise<MessageId>;
  reply(comment: { threadId: string; text: string }): Promise<MessageId>;
  resolve(threadId: string, resolved?: boolean): Promise<void>;
  delete(threadId: string, commentId?: string): Promise<void>;
  list(): Promise<PageCommentThread[]>;
  sendToAgent(options: PageCommentSend): Promise<{ status: 'handled'; reply?: string } | { status: WakeStatus | 'unknown'; threadId: string; commentId: string; thread: PageCommentThread; reply?: string }>;
  canSendToAgent(): Promise<'available' | 'no_session' | 'off' | 'writers_only'>;
  agentStatus(): Promise<PageAgentStatus>;
  onSendToAgent(listener: PageCommentListener): () => void;
  customAnchors(callbacks?: FrameAnchorCallbacks): Promise<PageAnchorController>;
}
