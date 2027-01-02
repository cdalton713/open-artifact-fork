/** Pictures written into a slide's markup as `data:` addresses. */
import { LIMITS } from './limits.ts';
import { svgMarkupProblem } from './svg-guard.ts';

const TYPES = new Set(['png', 'jpeg', 'gif', 'webp', 'avif']);
/** How the base64 of a file of each type begins. */
const BEGINNINGS: readonly [type: string, start: string][] = [
  ['png', 'iVBORw0KGgo'],
  ['jpeg', '/9j/'],
  ['gif', 'R0lGOD'],
  ['webp', 'UklGR'],
];
/** The parameters a drawing's address may keep as written. */
const SVG_PARAMETERS = new Set(['', ';base64', ';utf8', ';charset=utf-8']);

export type InlinePicture = { src: string } | { problem: string };

/** The address as a browser reads it: a drawing's bare `#` and `%` escaped, a wrong type put right. Or why nothing draws it. */
export function readInlinePicture(address: string): InlinePicture {
  if (address.length > LIMITS.inlinePictureBytes) {
    return { problem: `is ${Math.round(address.length / 1024)} KB as a data: URI \u2014 at most ${LIMITS.inlinePictureBytes / 1024} KB` };
  }
  const comma = address.indexOf(',');
  const declared = comma < 0 ? '' : address.slice('data:'.length, comma).trim();
  const type = declared.split(';', 1)[0]!.trim().toLowerCase();
  const body = address.slice(comma + 1);
  const encoded = /;\s*base64$/i.test(declared);
  if (type === 'image/svg+xml') return readDrawing(address, declared.slice(type.length), body, encoded);
  if (encoded) {
    if (TYPES.has(type.slice('image/'.length)) && declared === `${type};base64`) return { src: address };
    const found = BEGINNINGS.find(([, start]) => body.trimStart().startsWith(start));
    if (found) return { src: `data:image/${found[0]};base64,${body}` };
  }
  return { problem: 'is a data: URI that is not a png, jpeg, gif, webp, avif or svg picture \u2014 upload the file and use its /_blob/<id>' };
}

function readDrawing(address: string, parameters: string, body: string, encoded: boolean): InlinePicture {
  const escaped = encoded ? body : body.replace(/#|%(?![0-9a-f]{2})/gi, encodeURIComponent);
  let markup: string;
  try {
    markup = encoded
      ? new TextDecoder().decode(Uint8Array.from(atob(escaped), (char) => char.charCodeAt(0)))
      : decodeURIComponent(escaped);
  } catch {
    return { problem: 'is an svg data: URI that cannot be read' };
  }
  const bytes = new TextEncoder().encode(markup).length;
  if (bytes > LIMITS.svgBytes) return { problem: `holds an <svg> of ${Math.round(bytes / 1024)} KB \u2014 at most ${LIMITS.svgBytes / 1024} KB` };
  const problem = svgMarkupProblem(markup);
  if (problem) return { problem: `holds an <svg> that ${problem}` };
  if (escaped === body && SVG_PARAMETERS.has(parameters)) return { src: address };
  return { src: `data:image/svg+xml${encoded ? ';base64' : ''},${escaped}` };
}
