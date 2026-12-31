/**
 * Pictures that a page makes only when it hears that it is printed, mostly of a chart whose canvas its print styles take
 * away. The copy of a slide was made before that: it keeps a place for the picture and takes it when it is there.
 */

import { isSeen } from './boxes.ts';
import { pin } from './slide-copy.ts';
import type { Slideshow } from './slideshow.ts';
import type { Changes } from './undo.ts';

/** A picture smaller than this has no size of its own yet. */
const LEAST_SIZE_PX = 30;

type Drawn = HTMLImageElement | HTMLCanvasElement;
interface Item {
  copy: Drawn;
  original: Drawn | undefined;
  wasSeen: boolean;
  width: number;
  height: number;
}

const drawnIn = (root: Element): Drawn[] => [...root.querySelectorAll<Drawn>('img, canvas')];
const isPicture = (element: Element | undefined): element is HTMLImageElement => element instanceof HTMLImageElement;

/** The size the page gives the picture, whatever is in it. */
function ownSize(picture: HTMLImageElement): { width: number; height: number } {
  const probe = picture.cloneNode() as HTMLImageElement;
  probe.removeAttribute('alt');
  pin(probe, { 'align-self': 'start' });
  picture.before(probe);
  const { width, height } = getComputedStyle(probe);
  probe.remove();
  return { width: parseFloat(width), height: parseFloat(height) };
}

export class LatePictures {
  #waiting: { copy: HTMLImageElement; original: HTMLImageElement }[] = [];

  constructor(changes: Changes) {
    changes.listen(window, 'beforeprint', () => {
      for (const { copy, original } of this.#waiting) if (copy.complete && copy.naturalWidth === 0 && original.src && original.src !== copy.src) copy.src = original.src;
    });
  }

  /** Notes the pictures of a copied slide. The result is to be called once its printed parts show; `beside`: those at the foot. */
  watch(copy: HTMLElement, slide: HTMLElement, { printed }: Slideshow): (beside: HTMLElement[]) => void {
    const originals = drawnIn(slide);
    const items = drawnIn(copy).map((each, index): Item => ({ copy: each, original: originals[index], wasSeen: isSeen(each), width: each.offsetWidth, height: each.offsetHeight }));
    const isTakenAway = (part: Element): boolean => {
      for (let at: Element | null = part; at && at !== slide; at = at.parentElement) if (printed.get(at)?.shows === false) return true;
      return false;
    };
    const area = copy.offsetWidth * copy.offsetHeight;
    return (beside) => {
      const isChart = ({ copy: each, original, width, height }: Item): boolean =>
        !isPicture(each) && original instanceof HTMLCanvasElement && width * height > 0 && width * height < area * 0.8 && isTakenAway(original);
      const charts = items.filter(isChart);
      if (charts.some((chart) => isSeen(chart.copy))) return;
      const pictures = items.filter(({ copy: each, wasSeen }) => isPicture(each) && !wasSeen && isSeen(each) && !beside.some((part) => part.contains(each)));
      const inOrder = items.filter((item) => charts.includes(item) || pictures.includes(item));
      pictures.forEach((item, index) => {
        const { copy: picture, original } = item;
        if (!isPicture(picture) || !isPicture(original) || picture.getAttribute('src')) return;
        const at = inOrder.indexOf(item);
        const [previous, next] = [inOrder[at - 1], inOrder[at + 1]];
        // As many pictures as charts belong together one by one; otherwise a picture follows its chart.
        const following = previous && charts.includes(previous) && !(next && pictures.includes(next)) ? previous : undefined;
        const chart = pictures.length === charts.length ? charts[index] : following;
        const size = ownSize(picture);
        const hasSize = size.height > LEAST_SIZE_PX;
        if (!hasSize && !chart) return;
        if (!hasSize && chart) {
          const width = size.width > LEAST_SIZE_PX ? size.width : chart.width;
          pin(picture, { width: `${width}px`, height: `${(width * chart.height) / chart.width}px`, flex: 'none', 'object-fit': 'contain' });
        }
        this.#waiting.push({ copy: picture, original });
      });
    };
  }
}
