/**
 * Clicks a screen reader or switch control sends for the item it is on: no
 * finger, pen or mouse pressed the page, so the board's gestures never see
 * them. What such a click does to the item that has the focus.
 */

import type { BoardElement } from '@openartifactsai/whiteboard-core';
import { placementHint } from './item-hints.ts';
import type { ToolName } from './tools.ts';

/** What of a click tells who made it. */
export interface ClickOrigin {
  detail: number;
  buttons: number;
  /** The pointer that clicked (`''` or absent: none). */
  pointerType?: string;
  /** Firefox's own account of the source (0: unknown to it). */
  mozInputSource?: number;
}

/** Whether a click came without a press on the page. */
export function clickHasNoPress({ detail, buttons, mozInputSource }: ClickOrigin): boolean {
  return detail === 0 || buttons === 1 || mozInputSource === 0;
}

/** Whether it is VoiceOver's double tap on an iPhone or iPad: that is how someone there says "type in this". */
export function isVoiceOverTap({ detail, pointerType }: ClickOrigin, device: { apple: boolean; touchPoints: number }): boolean {
  return device.apple && device.touchPoints > 1 && detail === 0 && !pointerType;
}

/** The focused item and the board around it. */
export interface AssistedItem {
  type: BoardElement['type'];
  locked: boolean;
  /** What Enter does to an embed that runs or was stopped. */
  embed: 'use' | 'run-again' | undefined;
  /** A link card showing its page. */
  live: boolean;
  /** It is all that is selected. */
  alone: boolean;
  tool: ToolName;
  commenting: boolean;
  editable: boolean;
  /** The click is a {@link isVoiceOverTap}. */
  voiceOver: boolean;
}

/** Items whose words fill them. */
const TYPED_IN: ReadonlySet<BoardElement['type']> = new Set(['note', 'shape', 'text', 'table']);

/** Uses or restarts an embed, goes into a card's page, edits the item's words, or nothing. */
export function assistiveClickAction(item: AssistedItem): 'use' | 'run-again' | 'go-in' | 'edit' | undefined {
  if (item.commenting) return undefined;
  const drawing = item.editable && (item.tool === 'arrow' || placementHint(item.tool) !== undefined);
  if (item.embed !== undefined || item.live) return drawing ? undefined : (item.embed ?? 'go-in');
  if (!item.voiceOver || !item.editable || item.tool !== 'select') return undefined;
  return item.alone && !item.locked && TYPED_IN.has(item.type) ? 'edit' : undefined;
}
