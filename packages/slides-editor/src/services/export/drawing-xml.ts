/**
 * The markup of drawn objects beyond plain shapes: connectors that stay
 * attached to shapes, groups, free outlines, and what a picture carries with
 * it (its vector drawing, its video).
 */

import type { ArrowSize, Box, Line, ShapeElement } from './ooxml.ts';

/** One step of a free outline, px relative to its box. */
export type OutlineStep =
  | readonly ['M' | 'L', number, number]
  | readonly ['C', number, number, number, number, number, number]
  | readonly ['Z'];

const STEP_TAGS = { M: 'moveTo', L: 'lnTo', C: 'cubicBezTo' } as const;

/** The steps inside an `a:path`. `unit` turns px into the path's own units. */
export function outlineStepsXml(steps: readonly OutlineStep[], unit: (px: number) => number): string {
  return steps
    .map((step) => {
      if (step[0] === 'Z') return '<a:close/>';
      const [command, ...numbers] = step;
      let points = '';
      for (let i = 0; i < numbers.length; i += 2) points += `<a:pt x="${unit(numbers[i]!)}" y="${unit(numbers[i + 1]!)}"/>`;
      return `<a:${STEP_TAGS[command]}>${points}</a:${STEP_TAGS[command]}>`;
    })
    .join('');
}

/** Slide px in a point. */
const PX_PER_PT = 2;

/** `box` grown to whole points. */
export function wholePoints(box: Box): Box {
  const x = Math.floor(box.x / PX_PER_PT) * PX_PER_PT;
  const y = Math.floor(box.y / PX_PER_PT) * PX_PER_PT;
  return { ...box, x, y, w: Math.ceil((box.x + box.w) / PX_PER_PT) * PX_PER_PT - x, h: Math.ceil((box.y + box.h) / PX_PER_PT) * PX_PER_PT - y };
}

/** A free outline in a box of whole points, drawn where it was. */
export function onWholePoints(shape: ShapeElement): ShapeElement {
  if (!('steps' in shape.geometry)) return shape;
  const box = wholePoints(shape.box);
  const right = shape.box.x - box.x;
  const down = shape.box.y - box.y;
  const steps = shape.geometry.steps.map((step): OutlineStep => {
    if (step[0] === 'Z') return step;
    if (step[0] === 'C') return ['C', step[1] + right, step[2] + down, step[3] + right, step[4] + down, step[5] + right, step[6] + down];
    return [step[0], step[1] + right, step[2] + down];
  });
  return { ...shape, box, geometry: { ...shape.geometry, steps } };
}

/** The dash of a line: a named one, or its own lengths in line widths. */
export function dashXml(line: Pick<Line, 'dash' | 'pattern'>): string {
  if (line.pattern?.length) {
    // Dashes and gaps alternate, so an odd list goes round twice before it repeats.
    const lengths = line.pattern.length % 2 ? [...line.pattern, ...line.pattern] : line.pattern;
    let stops = '';
    for (let i = 0; i < lengths.length; i += 2) stops += `<a:ds d="${Math.round(lengths[i]! * 100000)}" sp="${Math.round(lengths[i + 1]! * 100000)}"/>`;
    return `<a:custDash>${stops}</a:custDash>`;
  }
  if (line.dash === 'dot') return '<a:prstDash val="sysDot"/>';
  if (line.dash === 'shortDash') return '<a:prstDash val="sysDash"/>';
  return line.dash === 'dash' ? '<a:prstDash val="dash"/>' : '';
}

/** An arrowhead's size against its line. */
export function arrowSizeXml(size: ArrowSize | undefined): string {
  return `w="${size?.width ?? 'med'}" len="${size?.length ?? 'med'}"`;
}

/** Where a connector's end is attached: a shape's id and which of its connection sites. */
export interface Attachment {
  id: number;
  site: number;
}

const CONNECTOR_PRESETS = { straight: 'straightConnector1', corner: 'bentConnector2', step: 'bentConnector3' } as const;

/** How a connector runs: straight, round one corner, or in a step whose riser stands at `at` of the way. */
export type ConnectorRun = { kind: 'straight' | 'corner' } | { kind: 'step'; at: number };

/** A `p:cxnSp`. `parts` are its already written properties, frame and paint. */
export function connectorXml(run: ConnectorRun, start: Attachment | undefined, end: Attachment | undefined, parts: { properties: string; frame: string; paint: string }): string {
  const attached = (tag: 'stCxn' | 'endCxn', to: Attachment | undefined): string => (to ? `<a:${tag} id="${to.id}" idx="${to.site}"/>` : '');
  const guide = run.kind === 'step' ? `<a:avLst><a:gd name="adj1" fmla="val ${Math.round(run.at * 100000)}"/></a:avLst>` : '<a:avLst/>';
  return (
    `<p:cxnSp><p:nvCxnSpPr>${parts.properties}<p:cNvCxnSpPr>${attached('stCxn', start)}${attached('endCxn', end)}</p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr>` +
    `<p:spPr>${parts.frame}<a:prstGeom prst="${CONNECTOR_PRESETS[run.kind]}">${guide}</a:prstGeom>${parts.paint}</p:spPr></p:cxnSp>`
  );
}

/** A `p:grpSp` whose children keep slide coordinates. `offset` and `extent` are the group's frame. */
export function groupXml(properties: string, frame: string, inner: string, children: string): string {
  return (
    `<p:grpSp><p:nvGrpSpPr>${properties}<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm>${frame}${inner}</a:xfrm></p:grpSpPr>${children}</p:grpSp>`
  );
}

/** The vector drawing of a picture whose bitmap is the fallback. */
export function vectorBlipXml(rel: string): string {
  return `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${rel}"/></a:ext></a:extLst>`;
}

/** The relationship that embeds a video's bytes; the plain `video` one names the same file for older readers. */
export const MEDIA_REL = 'http://schemas.microsoft.com/office/2007/relationships/media';

/** What a picture's `p:nvPr` holds when it plays a video. */
export function videoFileXml(video: string, media: string): string {
  return `<p:nvPr><a:videoFile r:link="${video}"/><p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="${media}"/></p:ext></p:extLst></p:nvPr>`;
}
