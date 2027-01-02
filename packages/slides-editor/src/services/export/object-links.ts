/** Links in a PowerPoint file: where one leads, how it is written, and which objects of a slide carry one. */

import { canLinkNode, isSafeHref, nodeAt, videoWatchUrl, type NodePath, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { linkLead } from '../../lib/show-link.ts';

/** A web address, a slide of the file (one-based), or a step of the show. */
export type LinkTarget = { href: string } | { slide: number } | { step: ShowStep };

type ShowStep = 'nextslide' | 'previousslide' | 'firstslide' | 'lastslide';

/** Gives a link its relationship id. */
export interface LinkIds {
  link(href: string): string;
  jump(slide: number): string;
}

const SHOW_STEPS: Partial<Record<string, ShowStep>> = { next: 'nextslide', previous: 'previousslide', first: 'firstslide', last: 'lastslide' };

/** Without it, office programs draw every linked word in the theme's link color. */
const KEEP_COLOR =
  '<a:extLst><a:ext uri="{A12FA001-AC4F-418D-AE19-62706E023703}">' +
  '<ahyp:hlinkClr xmlns:ahyp="http://schemas.microsoft.com/office/drawing/2018/hyperlinkcolor" val="tx"/></a:ext></a:extLst>';

function linkAttributes(target: LinkTarget, ids: LinkIds): string {
  if ('href' in target) return `r:id="${ids.link(target.href)}"`;
  if ('slide' in target) return `r:id="${ids.jump(target.slide)}" action="ppaction://hlinksldjump"`;
  return `r:id="" action="ppaction://hlinkshowjump?jump=${target.step}"`;
}

/** What a click on an object does. */
export const objectLinkXml = (target: LinkTarget, ids: LinkIds): string => `<a:hlinkClick ${linkAttributes(target, ids)}/>`;

/** What a click on words does; they stay in their own color. */
export const wordsLinkXml = (target: LinkTarget, ids: LinkIds): string => `<a:hlinkClick ${linkAttributes(target, ids)}>${KEEP_COLOR}</a:hlinkClick>`;

/** The slides a link can lead to, and the one it is on. */
export interface LinkPlaces {
  /** The ids of the slides in the file, in order. */
  ids: readonly string[];
  at: number;
  /** The slide of this deck a web address names. */
  linkedSlide(href: string): string | null;
}

function targetOf(href: string, { ids, at, linkedSlide }: LinkPlaces): LinkTarget | undefined {
  const lead = linkLead(href, linkedSlide(href), ids, at);
  if (lead === 'web') return isSafeHref(href) ? { href } : undefined;
  if (typeof lead !== 'number') return undefined;
  const step = SHOW_STEPS[href];
  return step ? { step } : { slide: lead + 1 };
}

const UNLINKED = new Set<SlideNode['kind']>(['connector', 'table', 'embed', 'rule']);

/**
 * Where a click on what the object at `path` draws leads: to the page of its hosted video, else where it or the
 * closest object around it links. A locked object's own link stays out of the file.
 */
export function linkOfObject(slide: Slide, path: NodePath, places: LinkPlaces): LinkTarget | undefined {
  const drawn = nodeAt(slide, path);
  if (!drawn || UNLINKED.has(drawn.kind)) return undefined;
  const watch = drawn.kind === 'image' ? videoWatchUrl(drawn.video?.link) : null;
  if (watch) return { href: watch };
  for (let within = path; within.length > 0; within = within.slice(0, -1)) {
    const node = nodeAt(slide, within);
    if (node?.kind === 'box' && node.artifact) return undefined;
    if (node?.link && !node.locked && canLinkNode(node)) return targetOf(node.link, places);
  }
  return undefined;
}
