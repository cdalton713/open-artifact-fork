/**
 * The editor's own text and icons grow with the system text size on iOS,
 * which web pages do not do by themselves. The stylesheet reads the
 * attribute and variables set here.
 */

/** The size of the system body text before anyone changes it. */
const BODY_POINTS = 17;
const MOST_PERCENT = 135;
const PROBE = { fontSize: 20, lineHeight: 30 };

/**
 * `all`: the browser grows text alone, so the whole editor can take it.
 * `popups`: it grows line heights too, which only floating surfaces (and a
 * phone-wide editor) have room for.
 */
export type TextGrowth = 'all' | 'popups';

export interface TextMeasures {
  /** Computed size of the system body font. */
  bodySize(): number;
  /** A 20px/30px box asked for twice the text size, as computed. */
  probe(): { fontSize: number; lineHeight: number };
}

/** Percent to grow by for a system body size, or null to leave it alone. */
export function textPercent(bodySize: number): number | null {
  const percent = Math.min(Math.round((100 * bodySize) / BODY_POINTS), MOST_PERCENT);
  return percent > 100 ? percent : null;
}

/** How this browser scales text when asked, or null when it does not. */
export function textGrowth(probe: { fontSize: number; lineHeight: number }): TextGrowth | null {
  if (!(probe.fontSize > PROBE.fontSize)) return null;
  return probe.lineHeight > PROBE.lineHeight ? 'popups' : 'all';
}

function measures(doc: Document): TextMeasures {
  const measured = (css: string) => {
    const sample = doc.createElement('div');
    sample.style.cssText = `position:absolute;visibility:hidden;${css}`;
    sample.textContent = 'M';
    (doc.body ?? doc.documentElement).append(sample);
    const style = doc.defaultView!.getComputedStyle(sample);
    const read = { fontSize: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight) };
    sample.remove();
    return read;
  };
  return {
    bodySize: () => measured('font:-apple-system-body;-webkit-text-size-adjust:100%').fontSize,
    probe: () => measured(`font-size:${PROBE.fontSize}px;line-height:${PROBE.lineHeight}px;-webkit-text-size-adjust:200%`),
  };
}

/** What growing the text writes to: a page's root element. */
export interface TextRoot {
  setAttribute(name: string, value: string): void;
  style: { setProperty(name: string, value: string): void };
}

export function growText(root: TextRoot, measure: TextMeasures): void {
  const percent = textPercent(measure.bodySize());
  const growth = percent === null ? null : textGrowth(measure.probe());
  if (percent === null || growth === null) return;
  root.setAttribute('data-larger-text', growth);
  root.style.setProperty('--ui-text-size', `${percent}%`);
  root.style.setProperty('--ui-icon-scale', String(percent / 100));
}

export function adoptSystemTextSize(doc: Document): void {
  if (doc.defaultView?.CSS?.supports?.('font', '-apple-system-body')) growText(doc.documentElement, measures(doc));
}
