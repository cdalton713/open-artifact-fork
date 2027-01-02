import type { Kit } from '../kit/index.ts';
import { interaction, type Interaction } from './controls.ts';
import { beatCards, focus, labels, type Beat, type Focus, type Frame, type Label, type Projector } from './overlay.ts';
import { box, card, clip, put, reveal, rr, view, type PaintContext } from './paint.ts';
import { at, canvas, changes, clean, crop, cut, diff } from './pixels.ts';
import { ease, framing, interpolate, mix, move, out, recordingsAt, schedule, steady, take, unit, type CameraMove, type Point, type Segment, type View } from './timing.ts';

type Parts = Record<string, unknown>;
type Helpers = ReturnType<typeof tools>;
type Painter = (ctx: PaintContext, seconds: number, pieces: Parts, h: Helpers) => void;

interface Pane {
  id?: number;
  at?: Point;
  size?: Point;
  round?: number | null;
  fill?: string;
  slide?: [number, number, Point][];
  show?: Point;
  draw?: Painter;
}

interface SoftwareFilm extends Interaction, Pane {
  start: View;
  size: Point;
  shadow?: string;
  frame?: Point;
  windows?: Pane[];
  back?: string;
  over?: string;
  labels?: Label[];
  keys?: Label[];
  beats?: Beat[];
  cam?: CameraMove[];
  clips?: (Segment | Segment[] | Segment[][] | Segment[][][])[];
  focus?: Focus[];
  veil?: string;
  above?: Painter;
  step?(time: number, ground: HTMLElement, helpers: Helpers): void;
  parts?(load: (name: string) => Promise<HTMLImageElement>, h: Helpers, kit: Kit): Parts | Promise<Parts>;
}

interface Workspace {
  film: SoftwareFilm;
  _parts?: Parts | Promise<Parts>;
  _P?: Parts;
}

function tools(ui: ReturnType<typeof interaction>['ui']) {
  return {
    E: ease, O: out, S: steady, u: unit, m: move, l: mix, lr: interpolate,
    cv: canvas, at, box, card, changes, clean, clip, crop, cut, diff, put, reveal, rr, view, ui,
  };
}

interface Chapter { id: string; dur: number; added?: boolean }

/** Only the authored chapters advance the product clock. */
export function chapterTime(id: string, chapters: readonly Chapter[], code: (name: string) => string | null): Point {
  let start = 0;
  for (const chapter of chapters) {
    if (chapter.id === id) return [start, Number(chapter.dur)];
    const text = code('scene-' + chapter.id + '.js') ?? '';
    const added = chapter.added ?? (text.startsWith('kit.from(') || (/^(video|photo|rec|blank|cut)-/.test(chapter.id) && !text.includes('W.space(')));
    if (!added) start += Number(chapter.dur);
  }
  return [0, 10000];
}

function viewport(kit: Kit, design?: Point): Frame {
  const width = kit.W;
  const height = kit.H;
  const frame: Point = design && design[0] > 0 && design[1] > 0 ? design : [width, height];
  return { width, height, scale: Math.min(width / frame[0], height / frame[1]), design: frame };
}

function drawingLayer(host: HTMLElement, frame: Frame, size: Point) {
  const layer = canvas(frame.width, frame.height);
  layer.style.cssText = 'position:absolute;left:0;top:0';
  host.append(layer);
  const ctx = Object.assign(layer.getContext('2d')!, { z: 1, size });
  return ({ x, y, zoom }: Projector): PaintContext => {
    ctx.resetTransform();
    ctx.clearRect(0, 0, layer.width, layer.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.z = zoom;
    ctx.size = size;
    ctx.setTransform(zoom, 0, 0, zoom, x, y);
    return ctx;
  };
}

function panel(host: HTMLElement, frame: Frame, film: SoftwareFilm, pane: Pane, index: number) {
  const [w, h] = pane.size ?? film.size;
  const round = pane.round === undefined ? (film.round === undefined ? 22 : film.round) : pane.round;
  const element = document.createElement('div');
  element.className = 'win';
  element.dataset.space = 'win';
  element.style.cssText = 'position:absolute;inset:0';
  const content = document.createElement('div');
  content.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0;overflow:hidden';
  content.style.width = w + 'px';
  content.style.height = h + 'px';
  if (round !== null) {
    content.style.background = pane.fill || film.fill || '#fff';
    content.style.borderRadius = round + 'px';
    content.style.boxShadow = '0 30px 80px ' + (film.shadow || 'rgba(0,0,0,.3)');
  }
  element.append(content);
  host.append(element);
  const ownSize: Point = [w, h];
  const surface = drawingLayer(element, frame, ownSize);
  return {
    id: pane.id ?? index, content, size: ownSize,
    paint(view: Projector, t: number, pieces: Parts, h: Helpers) {
      let place = pane.at ?? [0, 0];
      for (const [start, duration, goal] of pane.slide ?? []) {
        if (t <= start) break;
        place = interpolate(place, goal, move(t, start, duration)) as Point;
      }
      const z = view.zoom;
      const x = view.x + place[0] * z;
      const y = view.y + place[1] * z;
      const inside = x < frame.width + 90 && y < frame.height + 90 && x + w * z > -90 && y + ownSize[1] * z > -120;
      const visible = inside && (!pane.show || (t >= pane.show[0] && t < pane.show[1]));
      element.style.display = visible ? '' : 'none';
      if (!visible) return;
      content.style.transform = `translate(${x}px,${y}px) scale(${z})`;
      const ctx = surface({ x, y, zoom: z });
      h.ui.o = place;
      if (!pane.draw) return;
      const paint = (): void => pane.draw?.(ctx, t, pieces, h);
      if (round === null) paint();
      else clip(ctx, [0, 0, ...ownSize, round], paint);
    },
  };
}

function recorded(kit: Kit, panes: ReturnType<typeof panel>[], film: SoftwareFilm, start: number, end: number) {
  const clips = schedule((film.clips ?? []).flat(3)).filter((part) => part.at < end && part.stop > start);
  const videos = new Map<string, HTMLVideoElement>();
  const opening = recordingsAt(clips, start);
  for (const clip of clips) {
    if (videos.has(clip.key)) continue;
    const panel = panes.find(({ id }) => id === (clip.win ?? 0)) ?? panes[0]!;
    const [x, y, w, h] = clip.box ?? [0, 0, ...panel.size];
    const video = kit.video(clip.asset, {
      from: opening.get(clip.key)!.second,
      style: `position:absolute;object-fit:fill;left:${x}px;top:${y}px;width:${w}px;height:${h}px`,
    });
    panel.content.append(video);
    videos.set(clip.key, video);
  }
  return (time: number): void => {
    for (const [key, state] of recordingsAt(clips, time)) {
      const video = videos.get(key)!;
      Object.assign(video, { __filmOff: !state.visible });
      video.style.opacity = state.visible ? '' : '0';
      kit.seek(video, state.second);
    }
  };
}

export function productTools(current: () => unknown) {
  const shared = (): Workspace => current() as Workspace;
  const { ui, pointer } = interaction(() => shared()?.film ?? {});
  const h = tools(ui);
  const space = (id: string) => {
    let draw: (time: number) => void;
    return {
      async init(kit: Kit) {
        const w = shared();
        const film = w.film;
        const manifest = kit.json('scenes.json') as { scenes?: Chapter[] } | null;
        const [start, duration] = chapterTime(id, manifest?.scenes ?? [], (name) => kit.module(name));
        const end = start + duration;
        const frame = viewport(kit, film.frame);
        w._parts ??= film.parts?.((name) => kit.assets.image(name), h, kit) ?? {};
        const pieces = await w._parts;
        w._P = pieces;
        const ground = kit.el('div', { class: 'ground', style: 'overflow:hidden', html: film.back || '' });
        const panes = (film.windows ?? [film]).map((pane, index) => panel(ground, frame, film, pane, index));
        const overlay = drawingLayer(ground, frame, film.size ?? panes[0]!.size);
        const caption = labels(ground, 'label', film.labels ?? [], start, end, frame);
        const keys = labels(ground, 'keys', film.keys ?? [], start, end, frame);
        if (film.over) {
          const template = document.createElement('template');
          template.innerHTML = film.over;
          ground.append(template.content);
        }
        const beat = beatCards(ground, film.beats ?? [], start, end, frame);
        kit.stage.append(ground);
        const seek = recorded(kit, panes, film, start, end);
        draw = (local) => {
          const time = start + Math.max(0, Math.min(local, duration - 0.001));
          const [cx, cy, factor] = framing(film.start, film.cam ?? [], time);
          const zoom = frame.scale * factor;
          const view = { x: frame.width / 2 - cx * zoom, y: frame.height / 2 - cy * zoom, zoom };
          for (const pane of panes) pane.paint(view, time, pieces, h);
          seek(time);
          ui.o = [0, 0];
          const ctx = overlay(view);
          if (film.focus) focus(ctx, time, film.focus, film.veil);
          film.above?.(ctx, time, pieces, h);
          if (film.cursor) pointer().draw(ctx, time, zoom, ui.row('cursor'), ui.row('press').ms ?? 0, pieces);
          caption(time);
          keys(time);
          beat(time, view);
          film.step?.(time, ground, h);
        };
      },
      render(local: number) { draw(local); },
    };
  };
  return { take, h, space };
}
