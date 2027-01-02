/**
 * Clipboard-pasted reference screenshots in comments: sizing within annotation limits, protocol validation of the
 * mark-free reference annotation, and controller forwarding on both new comments and replies (with or without text).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readAnnotationInput } from '@openartifactsai/protocol';
import type { CommentsCapability, CommentThread } from '@openartifactsai/runtime';
import { referenceAnnotation, referencePictureSize } from '../src/annotate/picture.ts';
import { createComments, type CommentsAdapter } from '../src/index.ts';

const PNG_1X1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const makeThread = (id: string): CommentThread =>
  ({
    id,
    anchor: 'box',
    label: 'Box',
    location: {},
    status: 'open',
    messages: [{ id: `${id}m`, author: { id: 'u', name: 'Ana', kind: 'person' }, at: new Date(0).toISOString(), text: '' }],
  }) as unknown as CommentThread;

describe('pasted reference pictures in comments', () => {
  it('fits reference picture dimensions inside the host limit without upscaling', () => {
    assert.deepEqual(referencePictureSize(800, 600), { width: 800, height: 600 });
    assert.deepEqual(referencePictureSize(3200, 1600), { width: 1600, height: 800 });
    assert.deepEqual(referencePictureSize(1200, 2400), { width: 800, height: 1600 });
  });

  it('builds a valid protocol annotation with no drawn marks for a pasted screenshot', () => {
    const ann = referenceAnnotation({ png: PNG_1X1_BASE64, width: 1, height: 1 });
    const parsed = readAnnotationInput(ann);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    if (parsed.ok) {
      assert.deepEqual(parsed.annotation.marks, []);
      assert.equal(parsed.annotation.space.kind, 'reference');
      assert.equal(parsed.picture?.width, 1);
      assert.equal(parsed.picture?.height, 1);
    }
  });

  it('forwards pasted picture annotations on create and reply, even without words', async () => {
    const created: Record<string, unknown>[] = [];
    const replied: Array<{ id: string; text: string; options?: unknown }> = [];
    const capability = {
      list: async () => [makeThread('t1')],
      create: async (input: Record<string, unknown>) => (created.push(input), makeThread('t2')),
      reply: async (id: string, text: string, options?: unknown) => (replied.push({ id, text, options }), makeThread(id)),
      sendToAgent: async (id: string) => makeThread(id),
      asset: async () => new Uint8Array(),
      onChange: () => () => {},
    } as unknown as CommentsCapability;
    const adapter: CommentsAdapter<string> = {
      parse: (s) => s,
      serialize: (s) => s,
      label: (s) => s,
      location: () => ({}),
      state: () => 'ok',
      reveal: () => {},
      canComment: () => true,
      canSendToAgent: () => true,
    };
    const comments = createComments(adapter);
    await comments.start(capability);
    const ann = referenceAnnotation({ png: PNG_1X1_BASE64, width: 1, height: 1 });

    assert.equal(await comments.create('box', '', { annotation: ann, send: true, to: ['agent'] }), true);
    assert.equal(created.length, 1);
    assert.equal(created[0]!.text, '');
    assert.deepEqual(created[0]!.annotation, ann);

    assert.equal(await comments.reply('t1', '', { annotation: ann }), true);
    assert.equal(await comments.reply('t1', 'Match this layout', { annotation: ann, to: ['agent'] }), true);
    assert.equal(replied.length, 2);
    assert.equal(replied[0]!.text, '');
    assert.deepEqual(replied[0]!.options, { annotation: ann });
    assert.equal(replied[1]!.text, 'Match this layout');
    assert.deepEqual(replied[1]!.options, { to: ['agent'], annotation: ann });
  });
});
