/** A small node tree built from markup, enough for the code that reads speaker notes from the DOM. */

export interface TreeNode {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  childNodes: TreeNode[];
  parentNode: TreeNode | null;
  readonly nextSibling: TreeNode | null;
  getAttribute?: (name: string) => string | null;
  style?: { fontWeight: string; fontStyle: string };
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': '\u00a0' };

function makeNode(nodeType: number, nodeName: string, nodeValue: string | null): TreeNode {
  return {
    nodeType,
    nodeName,
    nodeValue,
    childNodes: [],
    parentNode: null,
    get nextSibling() {
      const siblings = this.parentNode?.childNodes ?? [];
      return siblings[siblings.indexOf(this) + 1] ?? null;
    },
  };
}

function makeElement(name: string, attributes: string): TreeNode {
  const values = new Map(Array.from(attributes.matchAll(/([\w-]+)="([^"]*)"/g), ([, key, value]) => [key, value!]));
  const styles = new Map((values.get('style') ?? '').split(';').map((rule) => rule.split(':').map((part) => part.trim()) as [string, string]));
  const node = makeNode(1, name.toUpperCase(), null);
  node.getAttribute = (key) => values.get(key) ?? null;
  node.style = { fontWeight: styles.get('font-weight') ?? '', fontStyle: styles.get('font-style') ?? '' };
  return node;
}

/** The tree of well-formed markup, in a `div`. */
export function treeOf(markup: string): TreeNode {
  const root = makeElement('div', '');
  let at = root;
  for (const [token, close, name, attributes = '', text] of markup.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
    if (close) {
      at = at.parentNode!;
      continue;
    }
    const node = name ? makeElement(name, attributes) : makeNode(3, '#text', text!.replace(/&\w+;/g, (entity) => ENTITIES[entity] ?? entity));
    node.parentNode = at;
    at.childNodes.push(node);
    if (name && name !== 'br' && !token.endsWith('/>')) at = node;
  }
  return root;
}

/** The first text node with these words. */
export function textNode(root: TreeNode, words: string): TreeNode {
  const find = (node: TreeNode): TreeNode | undefined => (node.nodeValue === words ? node : node.childNodes.map(find).find(Boolean));
  const found = find(root);
  if (!found) throw new Error(`No text node reads "${words}"`);
  return found;
}
