/**
 * The page as Markdown, for a page that declares no exports of its own: its headings, text, lists, tables, code and
 * links as they are now, with what a person put in its fields.
 *
 * Loaded by client/page.ts the first time the shell asks for the file. A command is `{request, isSecret}`; the answer
 * goes up as `__frame_markdown {request, text}`. What is in a secret field is never in it.
 *
 * Served as one classic script: esbuild bundles it, or from source the server joins the files it imports.
 */

(() => {
  'use strict';
  type Fields = Record<string, unknown>;
  type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  type IsSecret = (el: Element) => boolean;
  interface ModuleStart {
    send: (message: Fields) => void;
  }
  const w = window as Window & {
    /** Set by client/page.ts while it waits for this script. */
    __openArtifactsMarkdown?: (start: (env: ModuleStart) => (command: Fields) => void) => void;
  };

  /** How long the gaps between words are measured; after that words are joined as the page's source has them. */
  const MEASURE_MS = 2_000;
  /** The narrowest gap between two words that reads as a space, as a share of the line's height. */
  const GAP = 0.12;
  const LEFT_OUT = 'script,style,noscript,template,svg,canvas,iframe,object,embed,audio,video,dialog:not([open]),[data-uncommentable]';
  const BLOCK = 'address,article,aside,blockquote,dd,details,dialog,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,summary,table,ul';
  const HEADINGS = 'h1,h2,h3,h4,h5,h6';
  const TICKED = '\u25cf';
  const UNTICKED = '\u25cb';

  const isField = (el: Element): el is Field => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
  const flat = (text: string): string => text.replace(/\s+/g, ' ');

  /** Characters Markdown would read as marks, where they are the page's own words. */
  const escaped = (text: string): string => text.replace(/([\\`*_[\]<>])/g, '\\$1');

  /** An address as it may stand between a link's parentheses. */
  const address = (url: string): string => url.replace(/[\s()]/g, (char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`);

  /** What a field shows a reader. */
  function valueOf(field: Field, isSecret: IsSecret): string {
    if (field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio')) return field.checked ? TICKED : UNTICKED;
    if (field instanceof HTMLInputElement && /^(?:hidden|file|button|submit|reset|image|range|color)$/.test(field.type)) return '';
    if (isSecret(field) || field.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return '';
    if (field instanceof HTMLSelectElement) return Array.from(field.selectedOptions, (option) => (option.value ? flat(option.label).trim() : '')).filter(Boolean).join(', ');
    return field.value.trimEnd();
  }

  function pageAsMarkdown(isSecret: IsSecret): string {
    const until = performance.now() + MEASURE_MS;
    const range = document.createRange();
    /** The line box the last words ended in, and their last character; none at the start of a block. */
    let lastBox: DOMRect | undefined;
    let lastChar = '';

    /** The page can set words apart with nothing between them in its source: columns, a margin, a new line. */
    function isApart(node: Text): boolean {
      if (performance.now() > until) return false;
      range.selectNodeContents(node);
      const boxes = range.getClientRects();
      const [first, before] = [boxes[0], lastBox];
      lastBox = boxes[boxes.length - 1] ?? lastBox;
      if (!first || !before) return false;
      return first.top >= before.bottom - 1 || first.left - before.right > first.height * GAP || first.right < before.left;
    }

    /** Words between two marks: the spaces at their ends stay outside. */
    function marked(open: string, words: string, close: string): string {
      const inner = words.trim();
      return inner ? `${/^\s/.test(words) ? ' ' : ''}${open}${inner}${close}${/\s$/.test(words) ? ' ' : ''}` : words;
    }

    function textOf(node: Text): string {
      const words = flat(node.data);
      if (!words) return '';
      const apart = words.trim() !== '' && isApart(node);
      const space = apart && lastChar !== '' && !/\s/.test(lastChar) && !/^\s/.test(words) ? ' ' : '';
      lastChar = words.slice(-1);
      return space + escaped(words);
    }

    /** What is inside an element as one run of text. */
    function inline(parent: Node): string {
      let out = '';
      for (const node of parent.childNodes) {
        if (node instanceof Text) {
          out += textOf(node);
        } else if (node instanceof Element && !node.matches(LEFT_OUT)) {
          const piece = inlineElement(node);
          out += node.matches(BLOCK) && out && piece ? ` ${piece}` : piece;
        }
      }
      return out;
    }

    function inlineElement(el: Element): string {
      if (isField(el)) {
        const value = valueOf(el, isSecret);
        if (value) lastChar = ' ';
        return value ? ` ${value.split('\n').map(escaped).join(' ')} ` : '';
      }
      const tag = el.localName;
      if (tag === 'br') {
        lastChar = '\n';
        return '\n';
      }
      if (tag === 'img') {
        const src = el.getAttribute('src') ?? '';
        const alt = flat(el.getAttribute('alt') ?? '').trim();
        return !src || src.startsWith('data:') || src.startsWith('blob:') ? escaped(alt) : `![${escaped(alt)}](${address(src)})`;
      }
      if (tag === 'code' || tag === 'kbd' || tag === 'samp') {
        const code = flat(el.textContent ?? '').trim();
        lastChar = code.slice(-1);
        return !code ? '' : code.includes('`') ? `\`\` ${code} \`\`` : `\`${code}\``;
      }
      const words = inline(el);
      // A heading is strong as it is.
      if ((tag === 'strong' || tag === 'b') && !el.closest(HEADINGS)) return marked('**', words, '**');
      if ((tag === 'em' || tag === 'i') && !el.closest(HEADINGS)) return marked('*', words, '*');
      if (tag === 'del' || tag === 's') return marked('~~', words, '~~');
      const href = tag === 'a' ? (el.getAttribute('href') ?? '') : '';
      if (href && !/^\s*(?:javascript|data):/i.test(href)) return marked('[', words, `](${address(href.trim())})`);
      return words;
    }

    /** Code line by line: a page may lay each line out as a block of its own. */
    function codeLines(pre: Element): string {
      let out = '';
      const walk = (parent: Node): void => {
        for (const node of parent.childNodes) {
          if (node instanceof Text) out += node.data;
          else if (node instanceof Element && !node.matches(`${LEFT_OUT},button`)) {
            const isLine = node.localName === 'br' || /^(?:block|flex|grid|table|list-item)/.test(getComputedStyle(node).display);
            if (isLine && out && !out.endsWith('\n')) out += '\n';
            walk(node);
            if (isLine && out && !out.endsWith('\n')) out += '\n';
          }
        }
      };
      walk(pre);
      return out.replace(/^\n+|\s+$/g, '');
    }

    function cellText(cell: Element): string {
      lastChar = '';
      return inline(cell);
    }

    function table(el: Element): string {
      const rows = Array.from(el.querySelectorAll('tr')).filter((row) => row.closest('table') === el);
      const cells = rows.map((row) => Array.from(row.children, (cell) => cellText(cell).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|')));
      const width = Math.max(0, ...cells.map((row) => row.length));
      if (!width) return '';
      const line = (row: string[]): string => `| ${Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ')} |`;
      const caption = el.querySelector(':scope > caption');
      return [...(caption ? [cellText(caption).trim(), ''] : []), line(cells[0]!), line(Array.from({ length: width }, () => '---')), ...cells.slice(1).map(line)].join('\n');
    }

    function list(el: Element): string {
      let number = el instanceof HTMLOListElement ? el.start : 0;
      const items: string[] = [];
      for (const item of el.children) {
        if (item.matches(LEFT_OUT)) continue;
        const mark = el instanceof HTMLOListElement ? `${number++}. ` : '- ';
        const [first = '', ...rest] = blocks(item);
        // A list right under an item's words stays with them.
        const text = rest.reduce((all, block) => `${all}${/^(?:- |\d+\. )/.test(block) ? '\n' : '\n\n'}${block}`, first);
        if (text) items.push(mark + text.replace(/\n(?=[^\n])/g, `\n${' '.repeat(mark.length)}`));
      }
      return items.join('\n');
    }

    function block(el: Element): string[] {
      const tag = el.localName;
      if (tag === 'hr') return ['---'];
      if (tag === 'pre') {
        const code = codeLines(el);
        const fence = code.includes('```') ? '````' : '```';
        const language = /(?:^|\s)lang(?:uage)?-([\w+#-]+)/.exec(`${el.className} ${el.querySelector('code')?.className ?? ''}`)?.[1] ?? '';
        return code ? [`${fence}${language}\n${code}\n${fence}`] : [];
      }
      if (tag === 'table') return [table(el)].filter(Boolean);
      if (tag === 'ul' || tag === 'ol') return [list(el)].filter(Boolean);
      if (tag === 'blockquote') return [blocks(el).join('\n\n').replace(/^/gm, '> ').replace(/ +$/gm, '')];
      if (/^h[1-6]$/.test(tag)) {
        lastChar = '';
        const words = flat(inline(el)).trim();
        return words ? [`${'#'.repeat(Number(tag[1]))} ${words}`] : [];
      }
      return blocks(el);
    }

    /** What is inside an element as paragraphs: runs of words and inline elements, and the blocks between them. */
    function blocks(parent: Element): string[] {
      const out: string[] = [];
      let words = '';
      const end = (): void => {
        // Two spaces at the end of a line keep its break.
        const text = words.split('\n').map((line) => flat(line).trim()).join('  \n').trim();
        if (text) out.push(text);
        words = '';
        lastChar = '';
      };
      for (const node of parent.childNodes) {
        if (node instanceof Element && !node.matches(LEFT_OUT) && (node.matches(BLOCK) || (!isField(node) && node.querySelector(BLOCK)))) {
          end();
          out.push(...block(node));
        } else if (node instanceof Text) {
          words += textOf(node);
        } else if (node instanceof Element && !node.matches(LEFT_OUT)) {
          words += inlineElement(node);
        }
      }
      end();
      return out;
    }

    return `${blocks(document.body).join('\n\n')}\n`;
  }

  w.__openArtifactsMarkdown?.(({ send }) => ({ request, isSecret }) => {
    const text = pageAsMarkdown(typeof isSecret === 'function' ? (el) => isSecret(el) === true : () => true);
    send({ __frame_markdown: { request, text } });
  });
})();
