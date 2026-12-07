/** The page's input as a source reads it. */

import type { SampleInput, SampleWireImage } from '@openartifactsai/protocol';
import type { Turn } from './types.ts';

/**
 * `input` as turns: a string is one user turn; consecutive turns of one role are joined with a blank line; the images
 * go on the final user turn.
 */
export function inputTurns(input: SampleInput, images?: readonly SampleWireImage[]): Turn[] {
  const list = typeof input === 'string' ? [{ role: 'user' as const, content: input }] : input;
  const turns: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const turn of list) {
    const last = turns[turns.length - 1];
    if (last && last.role === turn.role) last.content = `${last.content}\n\n${turn.content}`;
    else turns.push({ role: turn.role, content: turn.content });
  }
  const out: Turn[] = turns.map((t) => ({ ...t }));
  const final = out[out.length - 1];
  if (images?.length && final && final.role === 'user') final.images = images.slice();
  return out;
}

/** The `data:` URL of an image. */
export function dataUrl(image: SampleWireImage): string {
  return `data:${image.mediaType};base64,${image.data}`;
}

/** A tool call's name, found by id in the assistant turns before (a tool result names only the call). */
export function toolNameOf(turns: readonly Turn[], id: string): string {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    if (turn.role === 'assistant') {
      const call = turn.toolCalls?.find((c) => c.id === id);
      if (call) return call.name;
    }
  }
  return id;
}
