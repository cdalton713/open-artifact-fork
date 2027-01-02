import { areaOf, captionFloor, captionMargins, colorAlpha, coveredWords, spanOfBoxes, stillThere, type Box } from './boxes.ts';
import { probing, showsAt, visibility } from './frame-checks.ts';
import { clip } from './rows.ts';

interface CaptionRow {
  owner: Element;
  text: string;
  letters: Box;
  position: Box;
}

interface CaptionRoom {
  span: Box | null;
  boxes: Box[];
  solid: boolean;
  rows: CaptionRow[];
}

const fraction = (box: Box, frame: DOMRect): Box => ({
  x: (box.x - frame.left) / frame.width, y: (box.y - frame.top) / frame.height,
  w: box.w / frame.width, h: box.h / frame.height,
});
const boxOf = (rect: DOMRect): Box => ({ x: rect.left, y: rect.top, w: rect.width, h: rect.height });

/** Sample only the film's own words. The caption background wraps each row separately. */
export function roomOnStage(stage: HTMLElement): CaptionRoom | null {
  const frame = stage.getBoundingClientRect();
  if (!frame.width || !frame.height || stage.querySelector('[data-film-join],[data-film-card]')) return null;
  const alpha = visibility(stage);
  const rows: CaptionRow[] = [];
  const boxes: Box[] = [];
  const solids = new Set<Element>();
  const insideCard = (el: Element): boolean => {
    for (let parent: Element | null = el; parent && parent !== stage; parent = parent.parentElement) if (solids.has(parent)) return true;
    return false;
  };
  let plain = !stage.querySelector('[data-set]');
  let solid = false;
  const candidates = stage.querySelectorAll('div, section, figure, article, li, p, span, button, img, video, svg, canvas');
  if (candidates.length > 1500) plain = false;
  for (const el of candidates) {
    if (!plain) break;
    if (el.id === 'fx' || el.closest('.film-caption, [data-film-held]') || insideCard(el) || alpha(el) < 0.1) continue;
    const box = fraction(boxOf(el.getBoundingClientRect()), frame);
    const size = areaOf(box);
    if (size < 0.004 || box.x >= 1 || box.y >= 1 || box.x + box.w <= 0 || box.y + box.h <= 0) continue;
    const css = getComputedStyle(el);
    const media = el.matches('img, svg, video, canvas') || css.backgroundImage.includes('url(');
    if (size > 0.7 || box.w >= 0.9) {
      if (media && box.h > 0.5) plain = false;
      continue;
    }
    if (!media && colorAlpha(css.backgroundColor) < 0.9 && parseFloat(css.borderTopWidth) === 0) continue;
    if (alpha(el) < 0.9) {
      if (size > 0.02) plain = false;
      continue;
    }
    solid ||= !media || size > 0.05;
    boxes.push(box);
    solids.add(el);
  }
  const walk = document.createTreeWalker(stage, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const short = Math.min(frame.width, frame.height);
  for (let count = 0; count < 600; count++) {
    const node = walk.nextNode();
    if (!node) break;
    const owner = node.parentElement;
    const text = (node.nodeValue ?? '').trim().replace(/\s+/g, ' ');
    if (!owner || !text || owner.closest('.film-caption, [data-film-held], style, script') || alpha(owner) < 0.9) continue;
    const css = getComputedStyle(owner);
    if (colorAlpha(owner.closest('svg') ? css.fill : css.color) < 0.5) continue;
    let letterCount = 0;
    for (const character of text) {
      if (/[\p{L}\p{N}]/u.test(character) && ++letterCount === 2) break;
    }
    if (!letterCount) continue;
    range.selectNodeContents(node);
    if (plain && !insideCard(owner) && !owner.closest('svg')) {
      const whole = fraction(boxOf(range.getBoundingClientRect()), frame);
      if (whole.h >= 0.025) boxes.push(whole);
    }
    if (owner.closest('[data-film-title], [data-film-placed]') || css.writingMode !== 'horizontal-tb' || css.mixBlendMode !== 'normal') continue;
    if (letterCount < 2) continue;
    for (const rect of range.getClientRects()) {
      if (rect.height < 0.014 * short || rect.left < frame.left || rect.right > frame.right) continue;
      const letters = { x: rect.left, w: rect.width, y: rect.top + 0.2 * rect.height, h: 0.6 * rect.height };
      const position = fraction(letters, frame);
      if (position.y >= 0 && position.y + position.h <= 1) rows.push({ owner, text, letters, position });
    }
  }
  return { span: plain ? spanOfBoxes(boxes) : null, boxes, solid, rows };
}

export function captionWarnings(stage: HTMLElement, nearby: CaptionRoom, allowLayout: boolean, lastScene: boolean) {
  const box = stage.querySelector<HTMLElement>(':scope > .film-caption');
  const room = box && roomOnStage(stage);
  if (!box || !room) return null;
  const automatic = box.style.bottom !== 'auto';
  const frame = stage.getBoundingClientRect();
  const visible = visibility(stage)(box) >= 0.1;
  const top = visible ? (box.getBoundingClientRect().top - frame.top) / frame.height : null;
  const floor = captionFloor(top, automatic, lastScene);
  let layout: string | null = null;
  if (allowLayout && room.span && nearby.span && stillThere(room.span, nearby.span)) {
    const gaps = captionMargins(room.boxes, floor, room.solid);
    if (gaps) {
      const px = (n: number, size: number) => Math.round(n * size / 10) * 10;
      const w = stage.offsetWidth || frame.width;
      const h = stage.offsetHeight || frame.height;
      layout = 'on a plain ground, what shares the frame has ' + px(gaps.left, w) + ' px left, ' + px(gaps.right, w) +
        ' right, ' + px(gaps.top, h) + ' above and ' + px(gaps.below, h) + (floor < 1 ? ' down to the captions' : ' below') +
        (gaps.fill === null ? '' : ', and fills ' + Math.round(gaps.fill * 100) + '% of the space') + '.';
    }
  }
  if (visible && box.firstElementChild) {
    const pills = Array.from(box.firstElementChild.getClientRects(), boxOf);
    for (const row of room.rows) {
      for (const pill of pills) {
        const hit = coveredWords(row.letters, pill);
        if (!hit || !nearby.rows.some((other) => other.text === row.text && stillThere(row.position, other.position))) continue;
        if (!probing(stage, () => showsAt(row.owner, hit.x, hit.y, box, frame))) continue;
        const direction = automatic ? 'above' : 'clear of';
        const overlap = '"' + clip(row.text, 40) + '" is covered by the captions. Move it, or what holds it, ' + direction + ' the captions.';
        return { layout, overlap };
      }
    }
  }
  return { layout, overlap: null };
}
