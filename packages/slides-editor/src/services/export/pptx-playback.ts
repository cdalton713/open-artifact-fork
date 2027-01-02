/**
 * PresentationML `<p:transition>` and `<p:timing>` writers for PowerPoint export.
 */

import type { Slide, SlideAdvance, Transition, TransitionDetails } from '@openartifactsai/slides-core';
import { timingOf } from '../builds.ts';
import { buildSteps } from '../present.ts';

export interface PptxAnimationStep {
  shapeId: number;
  clickGroup: number;
  auto?: boolean;
  exit?: boolean;
  durationMs: number;
  delayMs: number;
}

/** Writes `<p:transition>` supporting classic + all 12 styled transitions + timed advance. */
export function buildTransitionXml(
  transition?: Transition,
  style?: TransitionDetails,
  advance?: SlideAdvance,
): string {
  const advAttr = advance ? ` advClick="1" advTm="${Math.round(advance * 1000)}"` : '';
  const speed = style?.ms && style.ms >= 900 ? 'slow' : style?.ms && style.ms <= 350 ? 'fast' : 'med';
  const dir = style?.from === 'left' ? 'l' : style?.from === 'top' ? 'u' : style?.from === 'bottom' ? 'd' : 'r';

  // Older readers use the speed bucket. Readers with precise durations can
  // round-trip the original time through the ignorable extension attribute.
  const duration = style?.ms && Number.isFinite(style.ms)
    ? ` xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="p14" p14:dur="${Math.round(style.ms)}"`
    : '';
  const wrap = (inner: string) => `<p:transition spd="${speed}"${advAttr}${duration}>${inner}</p:transition>`;
  if (style?.as) {
    let inner = '<p:fade/>';
    switch (style.as) {
      case 'cover':
        inner = `<p:cover dir="${dir}"/>`;
        break;
      case 'uncover':
        inner = `<p:pull dir="${dir}"/>`;
        break;
      case 'wipe':
        inner = `<p:wipe dir="${dir}"/>`;
        break;
      case 'split':
        inner = `<p:split dir="${style.inward ? 'in' : 'out'}"/>`;
        break;
      case 'box':
        inner = '<p:zoom dir="in"/>';
        break;
      case 'diamond':
        inner = '<p:diamond/>';
        break;
      case 'circle':
        inner = '<p:circle/>';
        break;
      case 'clock':
        inner = '<p:wheel spokes="1"/>';
        break;
      case 'blinds':
        inner = '<p:blinds dir="horz"/>';
        break;
      case 'zoom':
        inner = '<p:zoom dir="out"/>';
        break;
      case 'cube':
        inner = `<p:push dir="${dir}"/>`;
        break;
      case 'black':
        inner = '<p:fade thruBlk="1"/>';
        break;
    }
    return wrap(inner);
  }

  if (transition === 'fade') return wrap('<p:fade/>');
  if (transition === 'push') return wrap(`<p:push dir="${style?.from ? dir : 'l'}"/>`);
  if (advAttr) return `<p:transition${advAttr}/>`;
  return '';
}

/** Use the same step sequence for the show and the PowerPoint file. A
 * single object can emit several shapes and have both an entry and an exit. */
export function shapeAnimations(slide: Slide, shapes: ReadonlyMap<number, number[]>): PptxAnimationStep[] {
  const events: PptxAnimationStep[] = [];
  const started = new Set<number>();
  for (const [index, step] of buildSteps(slide, { flow: false }).entries()) {
    const record = (child: number, exit: boolean): void => {
      const timing = slide.children[child]?.timing;
      const spec = timing === 'none' ? undefined : timing;
      for (const shapeId of shapes.get(child) ?? []) {
        events.push({
          shapeId, clickGroup: index + 1, exit, auto: step.auto,
          durationMs: spec?.duration ?? 500, delayMs: spec?.delay ?? 0,
        });
      }
    };
    step.enter.forEach(child => record(child, false));
    step.exit.forEach(child => record(child, true));
    // The file has no CSS animations: an object that plays its own fades the way it goes.
    step.play?.forEach(child => record(child, Boolean(timingOf(slide.children[child]!)?.exit)));
    // Parts of an object come in with the first of them.
    for (const [child] of step.pieces ?? []) {
      if (!started.has(child)) record(child, false);
      started.add(child);
    }
  }
  return events;
}

/** Plays or pauses a video when it is clicked, leaving the slide's own clicks alone. */
function clickToPlayXml(shapeId: number, nextId: () => number): string {
  const target = `<p:tgtEl><p:spTgt spid="${shapeId}"/></p:tgtEl>`;
  const clicked = `<p:cond evt="onClick" delay="0">${target}</p:cond>`;
  const held = (delay: number, inner: string): string =>
    `<p:par><p:cTn id="${nextId()}" fill="hold"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst><p:childTnLst>${inner}</p:childTnLst></p:cTn></p:par>`;
  const toggle =
    `<p:par><p:cTn id="${nextId()}" presetID="2" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst>` +
    `<p:childTnLst><p:cmd type="call" cmd="togglePause"><p:cBhvr><p:cTn id="${nextId()}" dur="1" fill="hold"/>${target}</p:cBhvr></p:cmd></p:childTnLst></p:cTn></p:par>`;
  return (
    `<p:seq concurrent="1" nextAc="seek"><p:cTn id="${nextId()}" restart="whenNotActive" fill="hold" evtFilter="cancelBubble" nodeType="interactiveSeq">` +
    `<p:stCondLst>${clicked}</p:stCondLst><p:endSync evt="end" delay="0"><p:rtn val="all"/></p:endSync>` +
    `<p:childTnLst>${held(0, held(0, toggle))}</p:childTnLst></p:cTn><p:nextCondLst>${clicked}</p:nextCondLst></p:seq>`
  );
}

/** A video's place in the slide's timeline: it waits to be started and plays once. */
function videoNodeXml(shapeId: number, id: number): string {
  return (
    `<p:video><p:cMediaNode vol="80000"><p:cTn id="${id}" fill="hold" display="0"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst></p:cTn>` +
    `<p:tgtEl><p:spTgt spid="${shapeId}"/></p:tgtEl></p:cMediaNode></p:video>`
  );
}

/** Writes PresentationML `<p:timing>`: click-ordered entrance/exit animations, then the videos of the shapes in `videos`. */
export function buildTimingXml(steps: readonly PptxAnimationStep[], videos: readonly number[] = []): string {
  if (steps.length === 0 && videos.length === 0) return '';
  let ctnId = 1;
  const nextId = (): number => ctnId++;

  const groups = new Map<number, PptxAnimationStep[]>();
  for (const step of steps) {
    const arr = groups.get(step.clickGroup) ?? [];
    arr.push(step);
    groups.set(step.clickGroup, arr);
  }

  const orderedGroups = [...groups.entries()].sort((a, b) => a[0] - b[0]);
  const clickNodes: string[] = [];

  for (const [, groupSteps] of orderedGroups) {
    const automatic = groupSteps.some(step => step.auto);
    const childPars = groupSteps.map((step, idx) => {
      const presetClass = step.exit ? 'exit' : 'entr';
      const nodeType = idx > 0 ? 'withEffect' : automatic ? 'afterEffect' : 'clickEffect';
      const duration = Math.max(1, Math.round(step.durationMs));
      const parId = nextId();
      const setId = nextId();
      const animId = nextId();
      const target = `<p:tgtEl><p:spTgt spid="${step.shapeId}"/></p:tgtEl>`;
      return (
        `<p:par><p:cTn id="${parId}" presetID="10" presetClass="${presetClass}" presetSubtype="0" fill="hold" nodeType="${nodeType}">` +
        `<p:stCondLst><p:cond delay="${Math.max(0, Math.round(step.delayMs))}"/></p:stCondLst>` +
        `<p:childTnLst>` +
        `<p:set><p:cBhvr><p:cTn id="${setId}" dur="1" fill="hold"><p:stCondLst><p:cond delay="${step.exit ? duration : 0}"/></p:stCondLst></p:cTn>${target}` +
        `<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr>` +
        `<p:to><p:strVal val="${step.exit ? 'hidden' : 'visible'}"/></p:to></p:set>` +
        `<p:animEffect transition="${step.exit ? 'out' : 'in'}" filter="fade"><p:cBhvr>` +
        `<p:cTn id="${animId}" dur="${duration}"/>${target}</p:cBhvr></p:animEffect>` +
        `</p:childTnLst></p:cTn></p:par>`
      );
    });
    const groupParId = nextId();
    clickNodes.push(
      `<p:par><p:cTn id="${groupParId}" fill="hold"><p:stCondLst><p:cond delay="${automatic ? 0 : 'indefinite'}"/></p:stCondLst><p:childTnLst>${childPars.join('')}</p:childTnLst></p:cTn></p:par>`,
    );
  }

  const rootId = nextId();
  const seqId = nextId();
  // A main sequence may not be empty.
  const main = clickNodes.length
    ? `<p:seq concurrent="1" nextAc="seek"><p:cTn id="${seqId}" dur="indefinite" nodeType="mainSeq">` +
      `<p:childTnLst>${clickNodes.join('')}</p:childTnLst></p:cTn>` +
      `<p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst>` +
      `<p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>`
    : '';
  const played = videos.map((shapeId) => clickToPlayXml(shapeId, nextId)).join('') + videos.map((shapeId) => videoNodeXml(shapeId, nextId())).join('');
  return (
    `<p:timing><p:tnLst><p:par><p:cTn id="${rootId}" dur="indefinite" restart="never" nodeType="tmRoot">` +
    `<p:childTnLst>${main}${played}</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`
  );
}
