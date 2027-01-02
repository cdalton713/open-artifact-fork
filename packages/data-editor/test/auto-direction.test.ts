import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { autoDirectionBlock, oneLine, type DirectionNode, type DirectionStyle } from '../src/edit/auto-direction.ts';

class Node implements DirectionNode<Node> {
  parent: Node | null = null;
  readonly tag: string;
  readonly style: Partial<DirectionStyle>;
  readonly children: Node[];
  private readonly text: string;
  private readonly attributes: string[];
  constructor(tag: string, style: Partial<DirectionStyle> = {}, children: Node[] = [], text = '', attributes: string[] = []) {
    this.tag = tag;
    this.style = style;
    this.children = children;
    this.text = text;
    this.attributes = attributes;
    for (const child of children) child.parent = this;
  }
  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join('');
  }
  hasAttribute(name: string): boolean {
    return this.attributes.includes(name);
  }
  closest(selector: string): Node | null {
    const tags = selector.split(', ');
    for (let node: Node | null = this; node; node = node.parent) if (tags.includes(node.tag)) return node;
    return null;
  }
  querySelectorAll(): Node[] {
    return this.children.flatMap((child) => [child, ...child.querySelectorAll()]);
  }
}

const styleOf = (node: Node): DirectionStyle => ({ unicodeBidi: 'plaintext', direction: 'ltr', display: 'block', whiteSpace: 'normal', ...node.style });
const blockFor = (words: Node): Node | null => autoDirectionBlock(words, styleOf);

describe('the block that takes dir="auto" while its words are edited', () => {
  it('is the nearest heading, paragraph or caption styled plaintext', () => {
    for (const tag of ['h1', 'h2', 'h3', 'h4', 'p', 'figcaption']) {
      const words = new Node('span');
      const block = new Node(tag, {}, [words]);
      assert.equal(blockFor(words), block, tag);
    }
    assert.equal(blockFor(new Node('div')), null);
    assert.equal(blockFor(new Node('h5')), null);
  });

  it('is left alone when it names a direction or is not plaintext', () => {
    assert.equal(blockFor(new Node('p', {}, [], '', ['dir'])), null);
    assert.equal(blockFor(new Node('p', { unicodeBidi: 'normal' })), null);
  });

  it('takes it in a flex or grid block when that block reads right to left', () => {
    const words = new Node('p', { display: 'flex', direction: 'rtl' });
    assert.equal(blockFor(words), words);
  });

  it('takes it in a left-to-right flex or grid block only when the words break lines', () => {
    for (const display of ['flex', 'inline-flex', 'grid', 'inline-grid']) assert.equal(blockFor(new Node('p', { display }, [], 'one line')), null, display);
    const separated = new Node('p', { display: 'grid' }, [], 'one\u2028two');
    assert.equal(blockFor(separated), separated);
    const paragraphs = new Node('p', { display: 'flex' }, [], 'one\u2029two');
    assert.equal(blockFor(paragraphs), paragraphs);
    for (const whiteSpace of ['pre', 'pre-wrap', 'pre-line', 'break-spaces']) {
      const kept = new Node('p', { display: 'flex' }, [new Node('span', { whiteSpace })]);
      assert.equal(blockFor(kept), kept, whiteSpace);
    }
  });

  it('does not count a form control that keeps its own breaks', () => {
    const words = new Node('p', { display: 'flex' }, [new Node('textarea', { whiteSpace: 'pre-wrap' })]);
    assert.equal(blockFor(words), null);
  });
});

describe('text pasted or dropped into words', () => {
  it('turns line breaks and Unicode separators into one space', () => {
    assert.equal(oneLine('one\u2028two'), 'one two');
    assert.equal(oneLine('one\u2029two'), 'one two');
    assert.equal(oneLine('one \r\n \u2028\u2029 two\nthree'), 'one two three');
    assert.equal(oneLine('\u2028edge\u2029'), ' edge ');
  });

  it('keeps spaces that have no break among them', () => {
    assert.equal(oneLine('one   two\tthree'), 'one   two\tthree');
  });
});
