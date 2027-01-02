import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BoxNode, ChartSpec, ImageNode, SlideNode, TextNode } from '@openartifactsai/slides-core';
import { deletedObjectsWords, enterHint, objectKind, objectName, selectedObjectsWords } from '../src/lib/object-names.ts';

const text = (tag: TextNode['tag'], words: string): TextNode => ({ kind: 'text', tag, runs: words ? [{ text: words }] : [], style: {} });
const picture = (extra: Partial<ImageNode>): ImageNode => ({ kind: 'image', src: '/_blob/a', style: {}, ...extra });
const chart = (extra: Partial<ChartSpec>): SlideNode => ({
  kind: 'chart', style: {}, chart: { kind: 'column', categories: ['Q1'], series: [{ name: 'Sales', values: [1] }, { name: 'Goal', values: [2] }], ...extra },
});
const card = (artifact: BoxNode['artifact'], children: SlideNode[]): BoxNode => ({ kind: 'box', style: {}, children, ...(artifact ? { artifact } : {}) });

describe('object names', () => {
  it('names text by its role and quotes its words', () => {
    assert.equal(objectName(text('h1', 'Q3   plan'), { index: 0, count: 3 }, false), 'Heading, “Q3 plan”, 1 of 3');
    assert.equal(objectName(text('p', ''), null, false), 'Text, Empty');
  });

  it('says whether a picture is described', () => {
    assert.equal(objectName(picture({}), { index: 1, count: 5 }, false), 'Image, no alt text, 2 of 5');
    assert.equal(objectName(picture({ alt: 'IMG_2041.jpg' }), null, false), 'Image, no alt text');
    assert.equal(objectName(picture({ alt: '', decorative: true }), null, false), 'Image, decorative');
    assert.equal(objectName(picture({ alt: 'A red barn' }), null, true), 'Image, “A red barn”, locked');
  });

  it('counts a group and leaves a spacer bare', () => {
    const group: SlideNode = { kind: 'box', group: true, style: {}, children: [text('p', 'One'), text('p', 'Two')] };
    assert.equal(objectName(group, null, false), 'Group, 2 objects, “One”');
    const spacer: SlideNode = { kind: 'box', style: { flex: '1' }, children: [] };
    assert.equal(objectName(spacer, { index: 0, count: 2 }, false), 'Spacer');
  });

  it('names a chart by its title, or else by the type that is drawn', () => {
    assert.equal(objectName(chart({ kind: 'pie', title: 'Share  by region' }), null, false), 'Chart, \u201cShare by region\u201d');
    assert.equal(objectName(chart({ kind: 'pie' }), null, false), 'Chart, Pie chart');
    assert.equal(objectName(chart({ kind: 'bar', stack: 'stacked' }), null, false), 'Chart, Stacked horizontal bar chart');
    assert.equal(objectName(chart({ series: [{ name: 'Sales', values: [1] }, { name: 'Goal', values: [2], kind: 'line' }] }), null, false), 'Chart, Bar and line chart');
  });

  it('calls a picture that plays a sound file an image', () => {
    assert.equal(objectKind(picture({ video: { src: 'project/sound/a.mp3' } })), 'image');
    assert.equal(objectKind(picture({ video: { src: '/_blob/clip' } })), 'video');
  });

  it('describes a shape by its label before its text', () => {
    const shape: SlideNode = { kind: 'shape', shape: 'rect', label: text('p', 'Go'), style: {} };
    assert.equal(objectName(shape, null, false), 'Shape, Rectangle, \u201cGo\u201d');
    assert.equal(objectName({ ...shape, ariaLabel: 'Start button' }, null, false), 'Shape, Rectangle, \u201cStart button\u201d');
  });

  it('names an artifact card by its words, and an ordinary box by its layout', () => {
    const link = { href: 'https://example.com/a' };
    const parts = [picture({ alt: 'Cover' }), text('p', 'Q3  plan')];
    assert.equal(objectName(card({ ...link, live: 'read' }, parts), { index: 1, count: 4 }, false), 'Live artifact, \u201cQ3 plan\u201d, 2 of 4');
    assert.equal(objectName(card(link, parts), null, false), 'Artifact link, \u201cQ3 plan\u201d');
    assert.equal(objectName(card(link, [picture({ alt: 'Cover' })]), null, false), 'Artifact link');
    assert.equal(objectName(card(undefined, [text('p', 'Q3 plan')]), null, false), 'Group, Column of 1, \u201cQ3 plan\u201d');
  });

  it('says a live artifact was removed and a link deleted', () => {
    const link = { href: 'https://example.com/a' };
    assert.equal(deletedObjectsWords(1, card({ ...link, live: 'edit' }, [])), 'Live artifact removed');
    assert.equal(deletedObjectsWords(1, card(link, [])), 'Artifact link deleted');
    assert.equal(deletedObjectsWords(2, card({ ...link, live: 'edit' }, [])), '2 elements deleted');
  });

  it('puts the count first when several are selected', () => {
    assert.equal(selectedObjectsWords(3, 'Text, “Hi”'), '3 objects selected; Text, “Hi”');
    assert.equal(selectedObjectsWords(1, 'Text, “Hi”'), 'Text, “Hi”');
  });

  it('tells a live artifact from a link to one when it goes', () => {
    const card = (live?: 'read'): BoxNode => ({ kind: 'box', group: true, style: {}, artifact: { href: 'open-artifacts://artifact/art_0123456789', ...(live ? { live } : {}) }, children: [text('p', 'Plan')] });
    assert.equal(deletedObjectsWords(1, card('read')), 'Live artifact removed');
    assert.equal(deletedObjectsWords(1, card()), 'Artifact link deleted');
    assert.equal(deletedObjectsWords(1, { kind: 'box', group: true, style: {}, children: [] }), 'Group deleted');
    assert.equal(deletedObjectsWords(2, card('read')), '2 elements deleted');
  });
});

describe('what Enter does', () => {
  const hint = (node: SlideNode, editable = true, several = false) => enterHint(node, { editable, several });
  const box = (extra: object): SlideNode => ({ kind: 'box', style: {}, children: [text('p', 'One')], ...extra }) as SlideNode;
  const table: SlideNode = { kind: 'table', style: {}, rows: [] };
  const shape = (name: 'rect' | 'line'): SlideNode => ({ kind: 'shape', shape: name, style: {} }) as SlideNode;
  const tabbed: SlideNode = { ...text('p', 'A'), tabs: [{ at: 300 }] };

  it('follows the kind of object', () => {
    assert.equal(hint(box({ group: true })), 'Press Enter to go into this group; Shift+Enter comes back up.');
    assert.equal(hint(box({ artifact: 'https://example.com/a' })), 'Press Enter to go inside.');
    assert.match(hint(text('h1', 'Hi'))!, /^Press Enter to edit this text\. .* Tab indents the line/);
    assert.match(hint(shape('rect'))!, /^Press Enter to edit this text\./);
    assert.match(hint(tabbed)!, /Tab usually types a tab character\.$/);
    assert.match(hint(table)!, /^Press Enter to edit the table;/);
  });

  it('is silent where Enter does nothing', () => {
    assert.equal(hint(box({ children: [] })), null);
    assert.equal(hint(shape('line')), null);
    assert.equal(hint(picture({ src: 'project/sound/a.mp3', video: { src: 'project/sound/a.mp3' } as ImageNode['video'] })), null);
  });

  it('leaves out editing for someone who can only read', () => {
    assert.equal(hint(text('p', 'Hi'), false), null);
    assert.equal(hint(table, false), null);
    assert.equal(hint(box({ group: true }), false), 'Press Enter to go into this group; Shift+Enter comes back up.');
  });

  it('keeps one of several', () => {
    assert.equal(hint(table, true, true), 'Press Enter to keep only this object selected.');
  });
});
