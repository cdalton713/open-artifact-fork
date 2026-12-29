import {
  applySplices, attributeValue, buildStartTag, decodeEntities, escapeAttribute, escapeText, evaluateHole, getAttribute,
  holeRanges, parseDcDocument, parseHole, parseTemplate, wholeHole,
  type HtmlElement, type HtmlNode, type Scope, type Splice,
} from '@openartifactsai/dc';

type Scalar = string | boolean | number | null;
interface ListCopy {
  at: number;
  field: string;
  html: string;
}

export interface LayerFields {
  values: Record<string, Scalar>;
  loops: ListCopy[];
  preserve?: boolean;
}

export function expressionFields(text: string): string[] {
  const names: string[] = [];
  const tokens = text.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Z_$][A-Z_$\d]*|[^\s]/gi) ?? [];
  for (const [index, token] of tokens.entries()) {
    if (tokens[index - 1] !== '.' && /^[a-z_$]/i.test(token) && !['true', 'false', 'undefined', 'null'].includes(token)) names.push(token);
  }
  return names;
}

export function layerNames(markup: string): string[] {
  return [...new Set(Array.from(holeRanges(markup)).flatMap(({ hole }) => expressionFields(hole.raw)))];
}

export function interactiveLists(board: string): boolean {
  if (/\b(?:setState|forceUpdate)\s*\(|\son\w+\s*=\s*['"][^'"]*\{\{/i.test(board)) return true;
  const props = parseDcDocument(board).props;
  return !!props && Object.values(props).some(prop => prop && typeof prop === 'object' &&
    (('editor' in prop && prop.editor === null) || ('default' in prop && Array.isArray(prop.default))));
}

const rowEvent = (name: string) => /^on[A-Z]/.test(name) || /^on(?:click|input|change|load|error|mouse|pointer|key|touch|focus|blur)/.test(name);
const touches = (text: string, names: Set<string>) => layerNames(text).some(key => names.has(key));

/** Only the logic, prop names and expressions can provide values. Markup also contains many unrelated names. */
function boardFields(source: string): Set<string> {
  const board = parseDcDocument(source);
  const keys = new Set<string>();
  if (!board.template) return keys;
  const collect = (text: string) => {
    for (const word of text.split(/[^a-z\d_$]+/i)) if (word) keys.add(word);
  };
  if (board.script) collect(board.script.body.text);
  for (const { hole } of holeRanges(board.template.text)) collect(hole.raw);
  for (const key of Object.keys(board.props ?? {})) keys.add(key);
  // While a prop editor specification is incomplete, the component may already expose the name.
  const raw = board.script?.propsAttr?.raw;
  if (raw && board.propsError) {
    const value = raw.slice(raw.indexOf('=') + 1).trim();
    try {
      const props = JSON.parse(decodeEntities(value.substring(1, value.length - 1)));
      for (const key of Object.keys(props)) keys.add(key);
    } catch {
      // The component has no readable declarations yet.
    }
  }
  return keys;
}

/** A checkbox with a string value of "false" is still checked. Keep the type of a single field in markup. */
function writeField(value: unknown, name: string | undefined, whole: boolean, row: boolean): string | undefined {
  const style = name?.toLowerCase().startsWith('style');
  if (typeof value === 'string') {
    if (!value && row && name) return style ? '{{undefined}}' : "{{''}}";
    if (value.includes('{') || value.includes('}') || /<script\b|data-dc-script/i.test(value)) return;
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return;
    const text = String(value);
    return whole && !style && parseHole(text).kind === 'literal' ? '{{' + text + '}}' : text;
  }
  if (row && !name) return '';
  if (value == null || typeof value === 'boolean') return '{{' + String(value) + '}}';
}

/** Capture independent lists below the selected root. A list that cannot be materialized keeps its original source. */
export function layerFields(markup: string, inputs: Scope, preserve = false, rendered = ''): LayerFields | null {
  const names = layerNames(markup + rendered);
  const values: Record<string, Scalar> = Object.create(null);
  for (const name of names) {
    if (!Object.hasOwn(inputs, name)) continue;
    const value = inputs[name];
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') values[name] = value;
  }
  const loops: ListCopy[] = [];
  if (!/<sc-for[\s>]/i.test(markup)) return Object.keys(values).length ? { values, loops } : null;
  const keep = { preserve: true, values, loops: [] };
  if (preserve) return keep;
  const model = parseTemplate(markup);
  let budget = 200_000, room = budget;
  const requireSafe = (ok: boolean) => {
    if (!ok) throw new RangeError();
  };

  const print = (node: HtmlNode, scope: Scope): string => {
    if (node.type === 'comment') {
      requireSafe(!touches(node.raw, new Set(Object.keys(scope))));
      return node.raw;
    }
    const locals = new Set(Object.keys(scope));
    const fill = (text: string, attr?: string) => {
      const whole = !!attr && !!wholeHole(text);
      const edits: Splice[] = [];
      for (const { hole, start, end } of holeRanges(text)) {
        const fields = expressionFields(hole.raw);
        requireSafe(hole.kind !== 'invalid' && fields.every(key => locals.has(key) || Object.hasOwn(inputs, key)));
        if (!fields.some(key => locals.has(key))) continue;
        const value = evaluateHole(hole, [scope, inputs]);
        const written = writeField(value, attr, whole, true);
        if (written === undefined) throw new TypeError();
        requireSafe(!!attr || !written || written.trim().length > 0 || written.includes(' '));
        room -= written.length;
        requireSafe(room >= 0);
        edits.push({ start, end, text: written });
      }
      return applySplices(text, edits);
    };
    if (node.type === 'text') return escapeText(fill(node.value));
    if (node.tag === 'sc-for') return list(node, scope);
    requireSafe(!getAttribute(node, 'dc-slot') && !['script', 'style', 'sc-slot'].includes(node.tag));
    const attrs = node.attrs.flatMap(attr => {
      if (attr.name === 'key' || (attr.value && rowEvent(attr.name) && touches(attr.value, locals))) return [];
      return [{ ...attr, value: attr.value === null ? null : fill(attr.value, attr.name) }];
    });
    const head = buildStartTag({ ...node, attrs });
    return node.closeStart < 0 ? head : head + node.children.map(child => print(child, scope)).join('') + markup.slice(node.closeStart, node.end);
  };

  function list(node: HtmlElement, scope: Scope) {
    const expr = wholeHole(attributeValue(node, 'list') ?? '');
    const rows = expr && evaluateHole(expr, [scope, inputs]);
    if (!Array.isArray(rows) || getAttribute(node, 'dc-slot')) throw new TypeError();
    budget -= rows.length * (node.end - node.start);
    requireSafe(budget >= 0);
    const key = attributeValue(node, 'as') || 'item';
    return rows.map((value, index) => {
      const row = { ...scope, [key]: value, $index: index };
      return node.children.map(child => print(child, row)).join('');
    }).join('');
  }

  try {
    const all = model.elements.filter(node => node.tag === 'sc-for');
    for (const [at, node] of all.entries()) {
      let owner = node.parent;
      if (!owner) continue;
      while (owner && owner.tag !== 'sc-for') owner = owner.parent;
      if (owner) continue;
      const expr = wholeHole(attributeValue(node, 'list') ?? '');
      if (expr?.kind !== 'path') return keep;
      const field = expr.segments[0]!;
      const rows = inputs[field];
      if (!Array.isArray(rows) || !rows.length) continue;
      const html = list(node, {});
      if (/<script\b|data-dc-script/i.test(html) || html.length > 200_000) return keep;
      loops.push({ at, field, html });
    }
  } catch {
    return keep;
  }
  return { values, loops };
}

/** The destination can supply a binding even when its current list is empty. */
export function transferLayer(source: string, data: LayerFields | null | undefined, fallback: string | null | undefined, destination: string, available: Scope): string {
  if (!data || !Array.isArray(data.loops) || !data.values) return fallback ?? source;
  if (data.preserve) return source;
  const defined = boardFields(destination);
  const present = (key: string) => defined.has(key) || (Object.hasOwn(available, key) && available[key] !== undefined);
  const model = parseTemplate(source);
  const lists = model.elements.filter(node => node.tag === 'sc-for');
  const changes: Splice[] = [];
  let last = -1;
  for (const loop of data.loops) {
    const node = lists[loop?.at];
    if (!node?.parent || typeof loop.html !== 'string' || present(loop.field)) continue;
    const original = wholeHole(attributeValue(node, 'list') ?? '');
    if (node.start < last || original?.kind !== 'path' || original.segments[0] !== loop.field) return source;
    last = node.end;
    changes.push({ start: node.start, end: node.end, text: loop.html });
  }
  const expanded = applySplices(source, changes);
  const edits: Splice[] = [];
  const parsed = parseTemplate(expanded);
  for (const { start, end, hole } of holeRanges(expanded)) {
    if (hole.kind !== 'path' || hole.segments.length !== 1) continue;
    const key = hole.segments[0]!;
    if (!Object.hasOwn(data.values, key) || present(key)) continue;
    const inside = parsed.elements.findLast(node => node.start <= start && node.end >= end);
    if (inside?.tag === 'style' || inside?.tag === 'script') continue;
    let shadowed = false;
    for (let parent = inside; parent; parent = parent.parent ?? undefined) {
      if (parent.tag === 'sc-for' && ((attributeValue(parent, 'as') ?? 'item') === key || key === '$index')) shadowed = true;
    }
    if (shadowed) continue;
    const attr = inside?.attrs.find(item => item.start <= start && item.end >= end);
    if (attr && (rowEvent(attr.name) || attr.name.startsWith('sc-'))) continue;
    const written = writeField(data.values[key], attr?.name, !!attr?.value && !!wholeHole(attr.value), false);
    if (written === undefined) continue;
    const text = attr ? escapeAttribute(written).replaceAll("'", '&#39;') : escapeText(written);
    edits.push({ start, end, text });
  }
  return applySplices(expanded, edits);
}
