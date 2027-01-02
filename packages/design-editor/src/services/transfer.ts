import type { ElementsPayload } from '../lib/clipboard-data.ts';
import { interactiveLists, layerFields, layerNames, transferLayer } from '../lib/layer-fields.ts';
import { useDocument } from '../state/document.ts';
import { boardApi } from './frames.ts';

function read(board: string, names: string[]) {
  if (!names.length) return {};
  try {
    return boardApi(board)?.copyValues?.(names) ?? {};
  } catch {
    return {};
  }
}

export function prepareFields(board: string, html: string[], rendered: (string | null)[], moving: boolean) {
  const names = html.flatMap((source, index) => layerNames(source + (rendered[index] ?? '')));
  if (!names.length) return [];
  const preserve = moving && interactiveLists(useDocument.getState().boards[board]?.source ?? '');
  const values = preserve ? {} : read(board, names);
  return html.map((source, index) => layerFields(source, values, preserve, rendered[index] ?? ''));
}

export function transferredLayers(payload: ElementsPayload, board: string, html = payload.html) {
  const source = useDocument.getState().boards[board]?.source ?? '';
  const values = payload.fields ? read(board, html.flatMap(layerNames)) : {};
  return html.map((part, index) => transferLayer(part, payload.fields?.[index], payload.rendered?.[index], source, values));
}
