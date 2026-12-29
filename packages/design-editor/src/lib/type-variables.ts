/** A CSS file can reserve --text-* names for sizes rather than font shorthands. */
import { cssIdent, type NormalizedTokens } from '@openartifactsai/design-system-core';
import { scanCss } from './css-scan.ts';

interface Rule {
  layer: boolean;
  root: boolean;
  utilities: string[];
  size: boolean;
  mixed: boolean;
}

function topLevel(text: string): string {
  let nesting = 0;
  let flat = '';
  for (const ch of text) {
    if (ch === '(') nesting++;
    else if (ch === ')') {
      if (nesting) nesting--;
      flat += ' ';
    } else if (!nesting) flat += ch;
  }
  return flat;
}

function rule(selector: string, top: boolean): Rule {
  const parts = top ? topLevel(selector).split(',').map(s => s.trim()) : [];
  const direct = top && selector.replace(/(?:^|,)\s*:(?:is|where)\(([^()]*)\)\s*(?=,|$)/gi, ',$1');
  return {
    layer: selector.split(/\s/, 1)[0]?.toLowerCase() === '@layer',
    root: !!direct && topLevel(direct).split(',').some(part => /^(?:html|:host|:root)$/i.test(part.trim())),
    utilities: parts.filter(name => name.startsWith('.text-')),
    size: false,
    mixed: false,
  };
}

/** Read only the outer stylesheet and its cascade layers. Quoted text,
 * comments and data URLs never introduce a rule or declaration. */
function typeSyntax(css: string): string {
  return scanCss(css).pieces.map(piece => {
    switch (piece.kind) {
      case 'comment':
      case 'import': return ' ';
      case 'string': return ' s ';
      case 'url': {
        if (!piece.quote) return ' s ';
        const raw = css.slice(piece.start, piece.end);
        return raw.slice(0, raw.indexOf(piece.quote)) + ' s ' + raw.slice(raw.lastIndexOf(piece.quote) + 1);
      }
      case 'text': return css.slice(piece.start, piece.end).replace(/\\[^.]/g, '?');
    }
  }).join('');
}

export function typeRules(css: string) {
  const text = typeSyntax(css);
  const info = { roots: new Map<string, string>(), sizes: new Set<string>(), classes: new Set<string>() };
  const stack: Rule[] = [];
  const overridden = new Set<string>();
  for (const match of text.matchAll(/([^;{}]*)([;{}]|$)/g)) {
    const line = match[1]!.trim();
    const boundary = match[2];
    const parent = stack.at(-1);
    if (boundary === '{') {
      if (parent) parent.mixed = true;
      stack.push(rule(line, stack.every(item => item.layer)));
      continue;
    }
    if (!parent) continue;
    if (line) {
      const i = line.indexOf(':');
      const name = i > 0 ? line.slice(0, i).trim() : '';
      const value = line.slice(i + 1, i + 300).trim();
      if (parent.root && (name.startsWith('--') || name === 'font' || name === 'font-family')) {
        info.roots.set(name, value);
        const base = topLevel(line.slice(i + 1)).trimEnd();
        const priority = base.lastIndexOf('!');
        const bare = priority >= 0 && base.slice(priority + 1).trim().toLowerCase() === 'important' ? base.slice(0, priority) : base;
        const words = bare.trim().slice(-200).split(/\s+/);
        const family = words.at(-1) ?? '';
        if (name.startsWith('--text-') && (words.length < 2 || !/^-?[^.\d\s-]/.test(family))) info.sizes.add(name.slice(2));
      }
      switch (name.toLowerCase()) {
        case 'font-size': parent.size = true; break;
        case 'line-height':
        case 'letter-spacing': break;
        case 'font-weight': parent.mixed ||= !/^var\(--tw-/i.test(value); break;
        default: parent.mixed = true;
      }
    }
    if (!boundary || boundary === '}') {
      if (parent.mixed || parent.size) {
        for (const name of parent.utilities) {
          if (parent.mixed) {
            overridden.add(name);
            info.classes.delete(name);
          } else if (!overridden.has(name)) info.classes.add(name);
        }
      }
      stack.pop();
    }
  }
  return info;
}

export function fontVariables(tokens: NormalizedTokens, css: string): Map<string, string> {
  const reserved = typeRules(css).sizes;
  const groups = [tokens.colors, tokens.spacing, tokens.shadows, tokens.radius, ...tokens.extras.map(f => f.tokens)];
  for (const group of groups) for (const entry of group) reserved.add(cssIdent(entry.name));
  const result = new Map<string, string>();
  for (const { styles } of tokens.groups) for (const { name } of styles) {
    if (!reserved.has(cssIdent('text-' + name))) result.set(name, '--text-' + cssIdent(name));
  }
  return result;
}
