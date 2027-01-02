import { useEffect, useState } from 'react';
import { CHART_FONT, estimateTextWidth, type TextWidth } from '@openartifactsai/slides-core';

let brush: CanvasRenderingContext2D | null | undefined;

/** Measures chart text in a font family on a shared canvas; estimates where the page has none. */
export function chartTextWidth(family: string = CHART_FONT): TextWidth {
  return (text, size, bold = false) => {
    brush ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    if (!brush) return estimateTextWidth(text, size, bold);
    const style = `${bold ? 600 : 400} ${size}px`;
    // A canvas keeps its last font when it cannot read one, such as a `var()`.
    brush.font = `${style} ${CHART_FONT}`;
    brush.font = `${style} ${family}`;
    return brush.measureText(text).width;
  };
}

/** Counts how often fonts finished loading, so what was measured in a fallback font can be measured again. */
export function useFontLoads(): number {
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    const again = (): void => setLoads((n) => n + 1);
    document.fonts?.addEventListener('loadingdone', again);
    return () => document.fonts?.removeEventListener('loadingdone', again);
  }, []);
  return loads;
}
