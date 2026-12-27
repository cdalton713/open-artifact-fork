/** A drawn diagram as a PNG, at twice its own size and on the ground it lies on: copied, or offered as a file. */
import { toast } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { copyPng, savePicture } from '../visuals/picture.ts';
import { diagramPng } from './diagram-png.ts';

/** The colour behind `element`: the nearest one that isn't see-through, or white. */
function groundOf(element: Element): string {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const { backgroundColor } = getComputedStyle(at);
    if (backgroundColor && backgroundColor !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(backgroundColor)) return backgroundColor;
  }
  return '#ffffff';
}

const pngOf = (svg: SVGSVGElement): Promise<Blob> => diagramPng(svg, groundOf(svg));

const gone = () => void toast.add({ title: uiText('This diagram can’t be turned into an image.'), type: 'error' });

export function copyDiagram(svg: SVGSVGElement | null): void {
  if (svg) void copyPng(pngOf(svg));
  else gone();
}

export function downloadDiagram(svg: SVGSVGElement | null, tabName: string | undefined): void {
  if (svg) savePicture(() => pngOf(svg), 'diagram', tabName);
  else gone();
}
