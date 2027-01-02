/** A read-only view of a file that is still being written. */
import { parseDcDocument } from './document.ts';
import { attributeValue, getAttribute, parseHtml, textContent, type HtmlAttribute, type HtmlElement, type HtmlNode } from './html.ts';
import { parseTemplate, type TemplateModel } from './template.ts';

const startTag = /<x-dc(?=[\s>])[^<>]{0,500}>/i;

export function writingBoard(source: string): boolean {
  if (!source || !startTag.test(source)) return false;
  if (/<\/(?:body|html)\s*>\s*$/i.test(source)) return false;
  const doc = parseDcDocument(source);
  if (doc.script) return doc.script.body.end === doc.script.end;
  return !doc.template || /<script\b(?![\s\S]*<\/script>)/i.test(source.slice(doc.template.end));
}

/** Keep the last complete token, including any white space before the unfinished one. */
export function previewFragment(body: string): string {
  const tag = body.lastIndexOf('<');
  const end = tag > body.lastIndexOf('>') ? tag : body.length;
  const hole = body.lastIndexOf('{{', end);
  let fragment = body.slice(0, hole >= 0 && !body.includes('}}', hole) ? hole : end);
  const entity = fragment.lastIndexOf('&');
  if (entity !== -1 && fragment.length - entity <= 34 && /^#?\w{0,32}$/.test(fragment.slice(entity + 1))) fragment = fragment.slice(0, entity);
  return fragment.endsWith('{') ? fragment.slice(0, -1) : fragment;
}

export function previewRepetitions(element: HtmlElement): number {
  const requested = (el: HtmlElement) => {
    const hint = parseInt(attributeValue(el, 'hint-placeholder-count') ?? '', 10);
    return hint > 0 ? Math.min(50, hint) : 0;
  };
  let remaining = 500;
  for (let at = element.parent; at && remaining > 1; at = at.parent) {
    if (at.tag === 'sc-for') remaining = Math.floor(remaining / Math.max(1, requested(at)));
  }
  return Math.min(requested(element), Math.max(1, remaining));
}

const blankPaint = 'linear-gradient(#0000,#0000)';
const localPaint = /^#[\w.:-]*$/;
const resource = /(?:image(?:-set|-rect)?|cross-fade|element|src|url|attr)$/i;

// Consume each CSS identifier once, including a hex escape and its optional terminator.
const cssName = /(?:[-\w\u0080-\uFFFF]|\\(?:[\da-f]{1,6}(?:\r\n|\s)?|[^\da-f]))+/gi;
const literalUrl = /^\(\s*(?:"([^"\\]*)"|'([^'\\]*)'|([^\s"'\\()]+))\s*\)/;
const literalAttribute = /^\(\s*[\w-]+\s*\)/;

/** Keep local paint servers and dimensions. A partially received stylesheet must not start downloads. */
export function previewCss(input: string): string {
  if (!input.includes('(') && !input.includes('@')) return input;
  input = input.replace(/(?<![\w\\-])url\(\s*(?:"[^"\\]*"|'[^'\\]*'|[^()'"\\\s]+)\s*\)/gi, full => {
    const address = full.slice(4, -1).trim().replace(/^['"]/, '');
    return address.startsWith('#') ? full : blankPaint;
  });
  let keepFrom = 0;
  const output: string[] = [];
  for (const token of input.matchAll(cssName)) {
    const name = token[0].toLowerCase();
    const end = token.index + token[0].length;
    const escaped = name.includes('\\');
    const rule = input[token.index - 1] === '@' && (escaped || name.includes('import'));
    const call = input[end] === '(' && (escaped || resource.test(name));
    if ((!call && !rule) || token.index < keepFrom) continue;
    if (name === 'url' && call) {
      const args = literalUrl.exec(input.slice(end));
      if (args && localPaint.test(args[1] ?? args[2] ?? args[3] ?? '')) continue;
    }
    if (name === 'attr' && literalAttribute.test(input.slice(end))) continue;
    output.push(input.slice(keepFrom, token.index), 'x');
    keepFrom = end;
  }
  return output.join('') + input.slice(keepFrom);
}

type Primitive = string | number | boolean;
export interface PreviewPage {
  model: TemplateModel;
  values: Record<string, Primitive>;
  ready: boolean;
}

function declaredValues(tail: string): Map<string, Primitive> {
  const values = new Map<string, Primitive>();
  const script = parseHtml(tail).find((node): node is HtmlElement =>
    node.type === 'element' && node.tag === 'script' && !!getAttribute(node, 'data-dc-script'));
  const metadata = script && attributeValue(script, 'data-props');
  if (!metadata) return values;
  try {
    const fields: unknown = JSON.parse(metadata);
    if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
      for (const [key, spec] of Object.entries(fields)) {
        if (!spec || typeof spec !== 'object' || !Object.hasOwn(spec, 'default')) continue;
        const value: unknown = spec.default;
        if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') values.set(key, value);
      }
    }
  } catch {
    // The next write can finish the attribute.
  }
  return values;
}

const staticTags = new Set([
  'article aside div span p h1 h2 h3 h4 h5 h6 header footer nav main section address blockquote pre figure figcaption hr',
  'ul ol li dl dt dd menu b strong i em u s small sub sup ins del abbr code br wbr time data var mark kbd samp cite q bdi bdo',
  'label button input textarea select datalist option optgroup output fieldset legend progress meter canvas audio picture img video',
  'ruby rt rp a area map details summary dialog table caption col colgroup thead tbody tfoot tr th td center font big strike tt nobr',
  'svg image path rect ellipse circle line polyline polygon text tspan textpath g defs lineargradient radialgradient stop metadata title desc filter symbol view switch foreignobject',
  'dfn acronym blink dir hgroup marquee search helmet style sc-if sc-for',
  'feblend fecolormatrix fecomponenttransfer fecomposite feconvolvematrix fediffuselighting fedisplacementmap',
  'fedistantlight fedropshadow feflood fefunca fefuncb fefuncg fefuncr fegaussianblur femerge femergenode',
  'femorphology feoffset fepointlight fespecularlighting fespotlight fetile feturbulence',
  'math semantics mi mn mo ms mtext mspace mrow msqrt mroot mfrac mfenced menclose mpadded mphantom mstyle merror',
  'msub msup msubsup mmultiscripts mprescripts munder mover munderover mtable mtr mtd mlabeledtr',
].join(' ').split(' '));
const networkFields = new Set(['href','xlinkhref','action','formaction','src','srcset','poster','background','data','ping','ref','usemap','srcdoc','manifest']);
const allowedFields = new Set([
  'id class classname style title lang dir hidden role tabindex align valign bgcolor color width height size key',
  'alt checked value defaultvalue defaultchecked label disabled readonly required selected multiple open placeholder maxlength minlength rows cols wrap type min max step list low high optimum controls htmlfor for',
  'colspan rowspan headers scope cellspacing cellpadding border frame rules start span reversed nowrap',
  'x y x1 y1 x2 y2 z cx cy rx ry r d points fx fy gradientunits gradienttransform spreadmethod transform transformorigin viewbox preserveaspectratio pathlength',
  'fill fillopacity fillrule stroke strokewidth strokedasharray strokedashoffset strokelinecap strokelinejoin strokemiterlimit strokeopacity opacity display visibility clip clippath filter offset stopcolor stopopacity',
  'direction fontfamily fontsize fontweight fontstretch fontstyle fontvariant textlength textanchor letterspacing wordspacing textdecoration textorientation dominantbaseline writingmode baselineshift startoffset xmlspace xmlns',
  'mode result in in2 operator stddeviation values scale radius floodcolor floodopacity filterunits primitiveunits vectorEffect overflow',
  'hintplaceholdercount hintplaceholderval shape coords spellcheck face popover noshade clear media',
  'fr dx dy rotate refx refy lengthadjust cursor cliprule colorinterpolation colorinterpolationfilters colorrendering',
  'imagerendering shaperendering textrendering paintorder pointerevents lightingcolor fontsizeadjust kerning alignmentbaseline',
  'k1 k2 k3 k4 edgemode basefrequency numoctaves seed stitchtiles tablevalues slope intercept amplitude exponent',
  'xchannelselector ychannelselector azimuth elevation surfacescale diffuseconstant specularconstant specularexponent',
  'kernelmatrix kernelunitlength divisor bias targetx targety order preservealpha pointsatx pointsaty pointsatz limitingconeangle',
  'systemlanguage xmlnsxlink accent accentunder bevelled columnalign columnlines columnspacing columnspan denomalign depth',
  'displaystyle fence largeop length linethickness lquote lspace mathbackground mathcolor mathsize mathvariant maxsize minsize',
  'movablelimits notation numalign rowalign rowlines rowspacing rquote rspace scriptlevel scriptminsize scriptsizemultiplier',
  'selection separator separators stretchy subscriptshift supscriptshift symmetric voffset',
].join(' ').toLowerCase().split(' '));

function localAttribute(name: string, value: string): HtmlAttribute {
  return { name, value, start: -1, end: -1 };
}

function hasLiveContent(source: string): boolean {
  if (/url\(|image-set\(|@import|\s(?:srcset|src|poster|ref)\s*=/i.test(source)) return true;
  if (/<\/?form\b|<(?:set|use)\b/i.test(source)) return true;
  const special = ['sc-', 'x-import', 'dc-import', 'script', 'image', 'iframe', 'video', 'audio', 'object',
    'embed', 'canvas', 'animate', 'marker', 'pattern', 'mask', 'clippath', 'feimage'];
  for (const match of source.matchAll(/<([a-z-]+)/gi)) {
    const name = match[1]!.toLowerCase();
    if (special.some(prefix => name.startsWith(prefix))) return true;
  }
  return false;
}

function fontAvailable(link: HtmlElement, available: readonly string[]): boolean {
  if (attributeValue(link, 'rel') === 'preconnect') return true;
  try {
    const url = new URL(attributeValue(link, 'href') ?? '', 'https://preview.invalid');
    return url.hostname === 'fonts.googleapis.com' && url.searchParams.getAll('family')
      .every(entry => available.includes(entry.split(':')[0]!));
  } catch {
    return false;
  }
}

function boxForImport(element: HtmlElement): void {
  const size = (attributeValue(element, 'hint-size') ?? '').split(',').map(Number);
  const styles = [attributeValue(element, 'style') ?? ''];
  size.slice(0, 2).forEach((value, i) => {
    if (Number.isFinite(value) && value > 0) styles.push((i === 0 ? 'width:' : 'height:') + value + 'px');
  });
  element.tag = element.rawTag = 'div';
  element.children = [];
  element.attrs = [localAttribute('style', styles.join(';')), localAttribute('data-preview-box', '')];
}

export function previewPage(source: string, fonts?: readonly string[]): PreviewPage | null {
  const open = startTag.exec(source);
  if (!open) return null;
  const intro = source.slice(0, open.index);
  const before = parseHtml(intro);
  const inspect = (items: HtmlNode[]): boolean => items.some(node => {
    if (node.type !== 'element') return false;
    const url = node.tag === 'link' ? attributeValue(node, 'href') : undefined;
    return (url != null && !url.startsWith('https:')) || inspect(node.children);
  });
  if (inspect(before)) return null;

  const body = source.slice(open.index + open[0].length);
  const close = body.lastIndexOf('</x-dc>');
  const raw = close === -1 ? previewFragment(body) : body.slice(0, close);
  const tail = close === -1 ? '' : body.slice(close + 7);
  const defaults = declaredValues(tail);
  const model = parseTemplate(raw);
  const values: Record<string, Primitive> = {};
  const header = intro.replace(/<script src="([^"]*)"><\/script>/, (tag, path: string) =>
    path.replace(/^[./]+/, '') === 'support.js' ? '' : tag);
  const needsSetup = Array.from(header.matchAll(/<(\w+)/g), match => match[1]!.toLowerCase());
  let ready = close >= 0 && !tail.includes('componentDidMount') &&
    !needsSetup.some(tag => tag === 'style' || tag === 'link' || tag === 'script');
  if (ready && fonts) {
    // Check the source, including attributes and tags that the drawing omits.
    if (hasLiveContent(raw)) ready = false;
    const content = raw.replace(/\son(\w+)="([^"]*)"/gi, (literal, name: string, body: string) =>
      name.length <= 40 && body.length <= 500 ? '' : literal);
    for (const hole of content.split('{{').slice(1)) {
      const boundary = hole.indexOf('}}');
      if (boundary < 0 || !defaults.has(hole.slice(0, boundary).trim())) ready = false;
    }
    for (const element of model.elements) {
      if (element.tag === 'helmet' && raw.slice(element.start, element.end).includes('{{')) ready = false;
    }
  }
  let next = 0;
  const field = (_literal: string, name: string): string => {
    const value = defaults.get(name.trim());
    if (value === undefined) {
      ready = false;
      return '{{pending}}';
    }
    const key = 'slot' + next++;
    values[key] = value;
    return '{{' + key + '}}';
  };
  const holes = /\{\{(.*?)\}\}/gs;

  function keep(node: HtmlNode, inHead: boolean): boolean {
    if (node.type === 'comment') {
      if (node.raw.startsWith('<!--') && !/--!?>$/.test(node.raw)) ready = false;
      return false;
    }
    if (node.type === 'text') {
      if (inHead) return false;
      node.value = node.value.replace(holes, field);
      return true;
    }
    if (node.tag === 'sc-helmet') node.tag = node.rawTag = 'helmet';
    const tag = node.tag;
    if ((tag === 'title' || tag === 'textarea') && node.closeStart === -1) ready = false;
    if (tag === 'link') {
      if (!fontAvailable(node, fonts ?? [])) ready = false;
      return false;
    }
    if (tag === 'style') {
      const css = textContent(node);
      if (node.closeStart < 0 || /url\(|@import|image-set\(/i.test(css)) ready = false;
      node.children = node.children.filter(child => child.type === 'text');
      for (const child of node.children) if (child.type === 'text') child.value = previewCss(child.value.replace(holes, ''));
      node.attrs = node.attrs.filter(attr => attr.name.toLowerCase() === 'media');
      return true;
    }
    if (tag === 'meta') return false;
    if (tag === 'form') node.tag = node.rawTag = 'div';
    if (tag === 'x-import' || tag === 'dc-import') boxForImport(node);
    if (!staticTags.has(node.tag)) {
      ready = false;
      return false;
    }
    if (inHead) return false;
    if (node.tag !== tag || tag.startsWith('sc-') || ['audio', 'video', 'image', 'canvas'].includes(tag)) ready = false;
    const attrs: HtmlAttribute[] = [];
    for (const attr of node.attrs) {
      const name = attr.name.toLowerCase();
      const key = name.replace(/[-:]/g, '');
      if (networkFields.has(key)) {
        if (key === 'href' || key === 'xlinkhref') {
          if (tag === 'a' || tag === 'area') attrs.push(localAttribute('data-preview-anchor', ''));
          if (['lineargradient', 'radialgradient', 'textpath'].includes(tag) && localPaint.test(attr.value ?? '')) attrs.push(attr);
        } else if (['src','srcset','poster','ref'].includes(key)) ready = false;
        continue;
      }
      if (!allowedFields.has(key) && !name.startsWith('data-') && !name.startsWith('aria-')) continue;
      if (key === 'alt' && tag === 'img') continue;
      if (attr.value !== null) {
        // Preserve booleans and numbers. The string "false" would set a checkbox.
        const token = /^\{\{([^{}]+)\}\}$/.exec(attr.value)?.[1];
        const scalar = token && defaults.get(token.trim());
        if (typeof scalar === 'boolean' || typeof scalar === 'number') {
          attr.value = field(attr.value, token!);
        } else if (allowedFields.has(key) && !['key', 'id', 'class', 'classname', 'title', 'value', 'defaultvalue', 'placeholder', 'label', 'alt'].includes(key)) {
          const css = attr.value.replace(holes, (_, token: string) => {
            const value = defaults.get(token.trim());
            if (value === undefined) ready = false;
            return String(value ?? '');
          });
          if (/url\(|@import|image-set\(/i.test(css)) ready = false;
          attr.value = previewCss(css);
        } else attr.value = attr.value.replace(holes, field);
      }
      attrs.push(attr);
    }
    if (tag === 'img' || tag === 'video') {
      attrs.push(localAttribute('data-preview-box', ''));
      if (tag === 'img') attrs.push(localAttribute('alt', ''));
    }
    node.attrs = attrs;
    node.children = node.children.filter(child => keep(child, tag === 'helmet'));
    return true;
  }

  model.nodes = model.nodes.filter(node => keep(node, false));
  return { model, values, ready };
}
