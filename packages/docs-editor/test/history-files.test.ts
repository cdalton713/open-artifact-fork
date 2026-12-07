import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Block, DocState, Inline } from '@openartifactsai/docs-core';
import { filesIn } from '../src/history/files.ts';

let next = 0;
const chars = (text: string): Inline[] => [...text].map(ch => ({ id: `c${next++}`, ch }));
const media = (id: string, attrs: Record<string, unknown>): Inline => ({ id, atom: 'media', attrs });
const para = (id: string, inline: Inline[]): Block => ({ id, type: 'paragraph', inline });
const doc = (blocks: Block[]): DocState => ({ rev: 1, blocks });

describe('files in a tab', () => {
  it('lists each picture once, in order, from text, tables and lists', () => {
    const blocks: Block[] = [
      para('p1', [...chars('a'), media('m1', { blob: 'blob/aa', mime: 'image/png', name: 'chart.png' })]),
      {
        id: 't1',
        type: 'table',
        children: [{ id: 'r1', type: 'tableRow', children: [{ id: 'c1', type: 'cell', children: [para('p2', [media('m2', { blob: 'blob/bb', mime: 'image/jpeg', alt: 'Team photo' })])] }] }],
      },
      para('p3', [media('m3', { blob: 'blob/aa', mime: 'image/png', name: 'chart.png' })]),
      para('p4', [media('m4', { src: 'https://example.com/x.gif' })]),
    ];
    const files = filesIn(doc(blocks), 'tab-a');
    assert.deepEqual(
      files.map(file => [file.key, file.name, file.mime, file.tab]),
      [
        ['blob/aa', 'chart.png', 'image/png', 'tab-a'],
        ['blob/bb', 'Team photo', 'image/jpeg', 'tab-a'],
        ['https://example.com/x.gif', 'Image', '', 'tab-a'],
      ],
    );
  });

  it('lists nothing for a tab with only text', () => {
    assert.deepEqual(filesIn(doc([para('p', chars('Words'))]), 't'), []);
  });
});
