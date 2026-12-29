import { splitTopLevel } from './capture-safe.ts';

type Part = { host: string; suffix: string; declarations: string };

/** The browser exposes no used style for the innards of a native widget. Keep the declarations of matching parts. */
export function widgetRule(selector: string, declarations: string): Part | undefined {
  const part = /::(?:-(?:webkit|moz)-[a-z-]+|file-selector-button)(?::[a-z-]+)*$/i.exec(selector);
  if (!part || part[0].includes('window-inactive')) return;
  const base = selector.slice(0, part.index);
  const host = !base || /[\s>~+]$/.test(base) ? base + '*' : base;
  return { host, suffix: part[0], declarations };
}

function appliesToPart(node: Element, suffix: string, scroll: boolean): boolean {
  if (suffix.startsWith('::-webkit-scrollbar')) return scroll;
  if (node.localName !== 'input') return (node.localName === 'progress' || node.localName === 'meter') && suffix.includes(node.localName);
  const { type } = node as HTMLInputElement;
  if (type === 'range') return suffix.includes('slider') || suffix.includes('range');
  return !['email', 'button', 'radio', 'hidden', 'submit', 'text', 'url', 'tel', 'password'].includes(type)
    && !['placeholder', 'range', 'slider', 'meter', 'progress'].some(name => suffix.includes(name));
}

/** Only CSSOM declarations, local fragment references and embedded images can enter the drawing's style sheet. */
export function portablePaint(text: string): boolean {
  return !/[<>{}\\\u0000]|\/\*|@import|image-set\s*\(/i.test(text) &&
    !/url\((?!\s*["']?(?:data:image\/|#))/i.test(text);
}

export function mixedMark(css: CSSStyleDeclaration, disabled: boolean): string {
  const size = Math.min(parseFloat(css.width), parseFloat(css.height));
  if (!Number.isFinite(size) || size <= 0) return '';
  const fill = disabled ? '#d1d1d1' : css.accentColor === 'auto' ? '#0075ff' : css.accentColor;
  return `content:"";display:block;margin-inline:auto;position:relative;top:50%;transform:translateY(-50%);` +
    `width:${size}px;height:${size}px;border-radius:2px;background-color:${fill};` +
    'background-image:linear-gradient(white,white);background-size:60% 16%;background-repeat:no-repeat;background-position:center';
}

/** Index potential generated boxes once for this drawing. Browsers still resolve the cascade and their content. */
export function generatedBoxes(doc: Document) {
  const parts: Part[] = [];
  const styles: string[] = [];
  const view = doc.defaultView!;
  const candidates = new Map<string, Set<string>>();
  const visited = new Set<CSSStyleSheet>();
  let unread = false;
  const active = (query: string) => !query || view.matchMedia(query).matches;
  const rules = (list: CSSRuleList, parent = '') => {
    for (const rule of list) {
      if (rule.type === CSSRule.IMPORT_RULE) {
        const imported = rule as CSSImportRule;
        if (imported.styleSheet && active(imported.media.mediaText)) scan(imported.styleSheet);
        continue;
      }
      if (rule.type === CSSRule.MEDIA_RULE && !active((rule as CSSMediaRule).conditionText)) continue;
      if (rule.type === CSSRule.SUPPORTS_RULE && !view.CSS.supports((rule as CSSSupportsRule).conditionText)) continue;
      let owner = parent;
      if (rule.type === CSSRule.STYLE_RULE) {
        const selector = (rule as CSSStyleRule).selectorText;
        const choices = splitTopLevel(selector).map(part => {
          if (!parent) return part;
          const root = `:is(${parent})`;
          return part.includes('&') ? part.replaceAll('&', () => root) : root + ' ' + part;
        });
        owner = choices.join(', ');
        for (const choice of choices) {
          const match = /:{1,2}(before|after)\s*$/i.exec(choice);
          if (!match) {
            if (choice.includes('::')) {
              const part = widgetRule(choice, (rule as CSSStyleRule).style.cssText);
              if (part && portablePaint(part.declarations)) parts.push(part);
            }
            continue;
          }
          const key = '::' + match[1]!.toLowerCase();
          const selector = choice.slice(0, match.index);
          if (!candidates.has(key)) candidates.set(key, new Set());
          candidates.get(key)!.add(selector.trim() || '*');
        }
      }
      if ('cssRules' in rule) rules((rule as CSSGroupingRule).cssRules, owner);
    }
  };
  function scan(sheet: CSSStyleSheet) {
    if (visited.has(sheet) || sheet.disabled || !active(sheet.media.mediaText)) return;
    visited.add(sheet);
    try {
      rules(sheet.cssRules);
    } catch {
      // An unreadable sheet can apply to any element.
      unread = true;
    }
  }
  let indexed = false;
  const index = () => {
    if (!indexed) {
      indexed = true;
      for (const sheet of [...doc.styleSheets, ...(doc.adoptedStyleSheets ?? [])]) scan(sheet);
    }
  };
  const hasBox = (element: Element, pseudo: string) => {
    index();
    if (unread || element.getRootNode() !== doc) return true;
    const possible = candidates.get(pseudo);
    if (!possible) return false;
    try {
      for (const selector of possible) if (element.matches(selector)) return true;
    } catch {
      return true;
    }
    return false;
  };
  const native = (element: Element, css: CSSStyleDeclaration): { attrs: string; mixed: boolean } | undefined => {
    const scroll = [css.overflowX, css.overflowY].some(axis => axis === 'auto' || axis === 'scroll');
    const widget = ['input', 'progress', 'meter'].includes(element.localName);
    if (!scroll && !widget) return;
    index();
    const key = `data-paint-part="${styles.length}"`;
    const target = `[${key}]`;
    const output: string[] = [];
    const variables = new Set<string>();
    if (element.getRootNode() === doc) {
      for (const { host, suffix, declarations } of parts) {
        if (!appliesToPart(element, suffix, scroll)) continue;
        try {
          if (!element.matches(host)) continue;
        } catch {
          continue;
        }
        for (const call of declarations.split('var(').slice(1)) {
          const name = call.trimStart().split(/[\s,)]/, 1)[0]!;
          if (/^--[-_\p{L}\p{N}]+$/u.test(name)) variables.add(name);
        }
        output.push(`${target}${suffix}{${declarations}animation:none;transition:none}`);
      }
    }
    for (const name of variables) {
      const value = css.getPropertyValue(name);
      if (value && portablePaint(value)) output.push(`${target}{${name}:${value}}`);
    }
    let mixed = false;
    if (widget) {
      const input = element as HTMLInputElement;
      for (const part of ['::before', '::after']) {
        const generated = hasBox(element, part) && view.getComputedStyle(element, part);
        if (generated && generated.content !== 'none' && generated.content !== 'normal') {
          const values: string[] = [];
          for (const property of generated) {
            const value = generated.getPropertyValue(property);
            if (!property.startsWith('--') && value && portablePaint(value)) values.push(property + ':' + value);
          }
          output.push(`${target}${part}{${values.join(';')};animation:none;transition:none}`);
        } else if (part === '::after' && input.type === 'checkbox' && input.indeterminate && css.appearance === 'auto') {
          const mark = mixedMark(css, input.matches(':disabled'));
          mixed = !!mark;
          if (mixed) output.push(`${target}::after{${mark}}`);
        }
      }
    }
    if (!output.length) return;
    styles.push(output.join(''));
    return { attrs: ' ' + key, mixed };
  };
  const sheet = () => {
    if (!styles.length) return '';
    const text = styles.join('\n');
    const size = /\drem\b/i.test(text) ? `:root{font-size:${view.getComputedStyle(doc.documentElement).fontSize}}` : '';
    return `<style>${size}${text}</style>`;
  };
  return { hasBox, native, sheet };
}

/** In a standalone copy a block with collapsing children no longer has its original parent. */
export function collapsedTop(root: HTMLElement, read = getComputedStyle): number {
  let largest = 0, least = 0;
  let box = root;
  for (let i = 0; i < 32; i++) {
    const style = read(box);
    if (!['block', 'list-item'].includes(style.display) || style.overflowY !== 'visible' ||
      parseFloat(style.paddingTop) || parseFloat(style.borderTopWidth) || style.getPropertyValue('margin-trim').includes('block')) break;
    let next: HTMLElement | undefined;
    for (const node of box.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) break;
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const child = node as HTMLElement;
      if (child.hasAttribute('data-dc-svg-mark')) continue;
      const css = read(child);
      if (css.display === 'none' || ['absolute', 'fixed'].includes(css.position) || css.cssFloat !== 'none') continue;
      if (css.display.startsWith('inline') || !child.getClientRects().length || (parseFloat(css.zoom) || 1) !== 1) break;
      const shift = css.position === 'relative' ? parseFloat(css.top) || 0 : 0;
      if (Math.abs(child.offsetTop - shift - (child.offsetParent === box ? 0 : box.offsetTop)) > 0.99) break;
      const margin = parseFloat(css.marginTop) || 0;
      largest = Math.max(margin, largest);
      least = Math.min(margin, least);
      next = child;
      break;
    }
    if (!next) break;
    box = next;
  }
  return largest + least;
}

/** Fix only the constraints a standalone box loses when it is drawn without the original style sheets. */
export function layoutStyles(node: Element, css: CSSStyleDeclaration, parent: CSSStyleDeclaration | null): string[] {
  const rules: string[] = [];
  // Native inputs of different types have different UA margins. A probe for a text field cannot predict them.
  if (['input', 'meter', 'progress'].includes(node.localName)) {
    rules.push('margin:' + css.margin, 'width:' + css.width, 'height:' + css.height);
  }
  if (css.display === 'table-cell') rules.push('vertical-align:' + css.verticalAlign, 'text-align:' + css.textAlign);
  if (css.display === 'table' || css.display === 'inline-table') rules.push('table-layout:fixed');
  if (parent?.display.includes('flex') && parent.flexWrap !== 'nowrap') rules.push('flex:0 0 auto');
  if (css.webkitLineClamp && css.webkitLineClamp !== 'none') {
    rules.push('display:-webkit-box', '-webkit-box-orient:' + css.webkitBoxOrient, '-webkit-line-clamp:' + css.webkitLineClamp);
  }
  if (parent && (parent.columnCount !== 'auto' || parent.columnWidth !== 'auto') && node.getClientRects().length > 1) {
    rules.push('height:auto', 'max-height:none', 'break-inside:' + css.breakInside);
  }
  if (css.overflowX === 'scroll' || css.overflowY === 'scroll' || css.overflowX === 'auto' || css.overflowY === 'auto') {
    const horizontal = (node as HTMLElement).offsetHeight - node.clientHeight - (parseFloat(css.borderTopWidth) || 0) - (parseFloat(css.borderBottomWidth) || 0);
    const vertical = (node as HTMLElement).offsetWidth - node.clientWidth - (parseFloat(css.borderLeftWidth) || 0) - (parseFloat(css.borderRightWidth) || 0);
    if (vertical > 1.5) rules.push('scrollbar-gutter:stable');
    if (horizontal > 1.5) rules.push('overflow-x:scroll');
    // A content-box width can already have the scrollbar subtracted. Reserve its space exactly once.
    if (css.boxSizing !== 'border-box' && node !== node.ownerDocument.body && node !== node.ownerDocument.documentElement) {
      const restore = (dimension: 'width' | 'height', gutter: number, extent: number, before: string, after: string) => {
        const size = parseFloat(css[dimension]);
        const extra = extent - parseFloat(before) - parseFloat(after) - size;
        if (gutter > 1.5 && extra > 1.5) rules.push(dimension + ':' + (size + extra) + 'px');
      };
      restore('width', vertical, node.clientWidth + vertical, css.paddingLeft, css.paddingRight);
      restore('height', horizontal, node.clientHeight + horizontal, css.paddingTop, css.paddingBottom);
    }
  }
  return rules;
}

/** Draw scrolled contents without scrolling the original. A flex or grid keeps its formatting context. */
export function scrollContents(element: Element, css: CSSStyleDeclaration, content: string): string {
  if ((!element.scrollLeft && !element.scrollTop) || element === element.ownerDocument.scrollingElement) return content;
  if (!['block', 'flow-root', 'grid', 'flex'].includes(css.display)) return content;
  const flow = css.display === 'flex' || css.display === 'grid' ? 'display:inherit;gap:inherit;grid-template:inherit;flex-flow:inherit;justify-content:inherit;align-items:inherit;' : '';
  return `<div style="${flow}position:relative;left:${-element.scrollLeft}px;top:${-element.scrollTop}px;width:100%;flex:none">${content}</div>`;
}
