/**
 * Views of media elements: pictures (photos in a taped frame, drawings
 * without one), videos and stickers.
 *
 * Uploaded files are stored as `/_blob/<id>`, served from the host's root
 * ({@link resolveAssetUrl}); drawings are restyled to the color
 * scheme's pen. A linked picture opens its link from the arrow in its
 * corner, see {@link PassiveLink}. A video plays on
 * a click of its play button, one at a time (`video-playback.ts`).
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { memo, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type PointerEvent as ReactPointerEvent, type ReactElement, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { ArrowUpRight, Play } from 'lucide-react';
import { FACE_STICKER_ART, IMAGE_FRAME_PADDING, elementTurn, imageAltText, imageCropCss, imageDrawingLook, isSvgBase64DataUrl, rotatedBoundingBox, stickerDrawingOf, stickerLabel, type ColorScheme, type DrawingLook, type ElementId, type ImageElement, type StickerElement } from '@openartifactsai/whiteboard-core';
import { drawnImageSrc, drawnPenScheme, type DrawnPen } from '../export/drawn-svg.ts';
import { isRasterLook } from '../lib/drawing-looks.ts';
import { distanceFromCenter } from '../lib/paint-queue.ts';
import { dropPicture, endWipe, lostPicture, NO_PICTURE, showsWhole, standIn, swapPicture, WIPE_MS, wipingPen, type PictureWipe, type WantedPicture } from '../lib/picture-swap.ts';
import { inFrameCapture } from '../lib/wet-strokes.ts';
import { lookRequestKey, requestDrawingLook, retainDrawingLook, type LookRequest } from '../services/drawing-looks.ts';
import { announce, notify } from '../services/announce.ts';
import { maybeSession } from '../services/session.ts';
import { useCamera } from '../state/camera.ts';
import { useDrawingLooks } from '../state/drawing-looks.ts';
import { usePresence } from '../state/presence.ts';
import { useSelection } from '../state/selection.ts';
import { useLayerPreview } from '../state/layer-preview.ts';
import { usePreviewedStyle } from '../state/style-preview.ts';
import { effectiveTool, useTool } from '../state/tool.ts';
import { useCoarsePointer } from '../ui/hooks.ts';
import { StickerGlyph } from '../ui/StickerGlyph.tsx';
import { useDrawnPen, useIsFeatured } from './hooks.ts';
import { stickerArrived, useStickerArriving } from '../state/sticker-arrivals.ts';
import { stickerPlayed, useStickerParty, useStickerPlay } from '../lib/sticker-party.ts';
import { stickerEmoji } from '../lib/noto-emoji.ts';
import { STICKER_ART_SHARE, stickerEyes } from '../lib/sticker-eyes.ts';
import { GazingSticker } from './GazingSticker.tsx';
import { useItemProps } from './item.tsx';
import { boardLinkElement, boardLinkTarget, linkDisplayUrl, resolveAssetUrl } from './links.ts';
import { PassiveLink } from './PassiveLink.tsx';
import { SketchWords } from './SketchWords.tsx';
import { sketchAskId, sketchAskText, sketchNotDrawnText, sketchNotDrawnWhy } from '../lib/screen-sketch.ts';
import { screenSketchSummary, sketchPartsId } from '../lib/sketch-summary.ts';
import { useCurrentItemHints } from '../state/item-hints.ts';
import { rotationStyle, type ViewStyle } from './style.ts';
import {
  VIDEO_PLAY_ATTRIBUTE,
  VIDEO_PLAY_BUTTON_PX,
  attachVideoClock,
  runVideoPress,
  stopVideo,
  takeToldStop,
  useVideoPlayback,
  videoPlayButtonSize,
  videoPressAction,
  type VideoPlayMode,
} from './video-playback.ts';
import { PaintingFrame, useDrawingEdits, useEditsDescription, type DrawingUnder } from './DrawingEdits.tsx';

/** Whether a picture is a drawing (shown without a frame). */
function isDrawing(src: string): boolean {
  return isSvgBase64DataUrl(src) || src.startsWith('data:image/svg+xml');
}

/** The painting of a drawing in a textured look, if it has one. */
function textureRequest(element: ImageElement, scheme: ColorScheme, scale: number): LookRequest | undefined {
  const look = imageDrawingLook(element);
  if (look === undefined || !isRasterLook(look)) return undefined;
  return { src: element.src, look, scheme, w: element.w, h: element.h, scale };
}

/** Whether the element in `view` is in the viewport; followed only while `needed`. */
function useInView(view: RefObject<HTMLDivElement | null>, needed: boolean): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const node = view.current;
    if (!needed || node === null) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => setInView(entries.some((entry) => entry.isIntersecting)));
    observer.observe(node);
    return () => observer.disconnect();
  }, [needed, view]);
  return inView;
}

/** What the view of a drawing shows in its clip. */
interface DrawingPictures {
  src: string;
  /** The key of the picture's `<img>`, which stays in place as the one that leaves when a wipe brings the next. */
  turn: number;
  /** The look the picture is drawn in. */
  look: DrawingLook | undefined;
  img: ComponentProps<'img'>;
  /** The picture being wiped away: an `<img>` beside the first, after it. */
  leaving: ReactElement | null;
}

/**
 * The picture of `drawing` in its look. A textured look is asked for only
 * while `view` is in the viewport, the drawings nearest its middle first;
 * until it is painted the last picture stands in, or the plain drawing when
 * there is none (`lib/picture-swap.ts`).
 */
function useDrawingPictures(drawing: ImageElement | undefined, pen: DrawnPen, crop: ViewStyle | undefined, view: RefObject<HTMLDivElement | null>): DrawingPictures | undefined {
  const [swap, setSwap] = useState(NO_PICTURE);
  const [running, setRunning] = useState<PictureWipe | undefined>(undefined);
  const image = useRef<HTMLImageElement>(null);
  const scale = useDrawingLooks((state) => state.scale);
  const { wipe } = swap;
  const drawn = drawing !== undefined && wipe !== undefined ? { ...drawing, style: wipe.look } : drawing;
  const drawnPen = wipingPen(swap, pen);
  const request = drawn === undefined ? undefined : textureRequest(drawn, drawnPenScheme(drawnPen), scale);
  const key = request === undefined ? undefined : lookRequestKey(request).key;
  const painted = useDrawingLooks((state) => (key === undefined ? undefined : state.painted.get(key)));
  const unpaintable = useDrawingLooks((state) => key !== undefined && state.unpaintable.has(key));
  const lost = useDrawingLooks((state) => lostPicture(swap, state.painted));
  const inView = useInView(view, request !== undefined);

  const still = inFrameCapture();
  const unpainted = (): string => (drawn === undefined ? '' : drawnImageSrc(drawn, drawnPen));
  const wanted: WantedPicture | undefined =
    drawn === undefined
      ? undefined
      : {
          url: painted ?? (request === undefined || unpaintable ? unpainted() : undefined),
          painting: painted === undefined ? undefined : key,
          look: unpaintable ? undefined : imageDrawingLook(drawn),
          pen: drawnPen,
          w: drawn.w,
          h: drawn.h,
          crop: drawn.crop ? JSON.stringify(drawn.crop) : '',
        };
  const kept = lost === undefined ? swap : dropPicture(swap, lost);
  const next = wanted === undefined ? NO_PICTURE : swapPicture(kept, wanted, still);
  if (next !== swap) setSwap(next);
  const waited = wanted === undefined ? undefined : standIn(next, wanted, still);

  const held = waited?.painting ?? next.wipe?.from.painting;
  // Before the next painting's effect lets go of the last one.
  useLayoutEffect(() => {
    if (inView && held !== undefined) return retainDrawingLook(held);
  }, [inView, held]);
  useEffect(() => {
    if (!inView || !request || !key) return;
    const release = retainDrawingLook(key);
    const box = view.current?.getBoundingClientRect();
    void requestDrawingLook({ ...request, rank: box === undefined ? 0 : distanceFromCenter(box, { width: innerWidth, height: innerHeight }) });
    return release;
  }, [key, inView]);

  const end = (): void => setSwap((now) => (now.wipe === wipe ? endWipe(now) : now));
  // Both pictures move together, once the new one can be drawn.
  useLayoutEffect(() => {
    if (wipe === undefined) return;
    let current = true;
    const start = (): void => {
      if (current) setRunning(wipe);
    };
    (image.current?.decode() ?? Promise.resolve()).then(start, start);
    return () => {
      current = false;
    };
  }, [wipe]);
  useEffect(() => {
    if (wipe === undefined || running !== wipe) return;
    const timer = setTimeout(end, 2 * WIPE_MS);
    return () => clearTimeout(timer);
  }, [wipe, running]);

  if (wanted === undefined) return undefined;
  const whole = waited !== undefined && showsWhole(waited, wanted);
  const moving = next.wipe !== undefined && running === next.wipe ? '' : undefined;
  return {
    src: waited?.url ?? wanted.url ?? unpainted(),
    turn: next.turn,
    look: waited === undefined ? (wanted.url === undefined ? undefined : wanted.look) : waited.look,
    img: {
      ref: image,
      style: crop ?? (whole ? { objectFit: 'contain' } : undefined),
      onError: waited === undefined ? undefined : () => setSwap((now) => dropPicture(now, waited.url)),
      ...(next.wipe === undefined ? {} : { 'data-wb-wipe': 'in', 'data-wb-wiping': moving }),
    },
    leaving:
      next.wipe === undefined ? null : (
        <img key={next.turn - 1} src={next.wipe.from.url} alt="" draggable={false} style={crop} data-wb-wipe="out" data-wb-wiping={moving} onAnimationEnd={end} onError={end} />
      ),
  };
}

/* ------------------------------------------------------------------------ */
/* Picture and video                                                        */
/* ------------------------------------------------------------------------ */

/** The drawing without a layer rubbed out on its own, in the drawing's look, where that layer was rubbed out. */
function LayerUnderView({ look, under, pen, crop, moving }: { look: ImageElement; under: DrawingUnder; pen: DrawnPen; crop: ViewStyle | undefined; moving: boolean }) {
  const view = useRef<HTMLDivElement>(null);
  const drawing = { ...look, src: under.src };
  const pictures = useDrawingPictures(moving ? undefined : drawing, pen, crop, view);
  return (
    <div ref={view} className="wb-image-clip wb-under" style={under.style} aria-hidden="true"
      data-wb-layer-under={under.layer} data-wb-preparing={under.preparing ? '' : undefined}>
      <img key={pictures?.turn} src={pictures?.src ?? drawnImageSrc(drawing, pen)} alt="" draggable={false} style={crop} {...pictures?.img} />
      {pictures?.leaving}
    </div>
  );
}

/** A picture or video, framed and taped unless it is a drawing; optionally linked. */
export const ImageView = memo(function ImageView({ element: saved }: { element: ImageElement }) {
  const moving = useLayerPreview(state => state.preview?.id === saved.id ? state.preview.composite : undefined);
  const element = moving ? { ...saved, src: moving } : saved;
  const pen = useDrawnPen(element);
  const scheme = drawnPenScheme(pen);
  const item = useItemProps(element);
  const plain = isDrawing(element.src);
  const view = useRef<HTMLDivElement>(null);
  const previewed = usePreviewedStyle(element.id);
  const look = previewed === undefined ? element : { ...element, style: previewed };
  const style: ViewStyle = { left: element.x, top: element.y, width: element.w, height: element.h, ...rotationStyle(element), ...(plain ? {} : { padding: IMAGE_FRAME_PADDING }) };
  const crop = element.crop ? (imageCropCss(element.crop) as ViewStyle) : undefined;
  const pictures = useDrawingPictures(plain && !moving ? look : undefined, pen, crop, view);
  const src = moving ? drawnImageSrc(look, pen) : pictures?.src ?? resolveAssetUrl(element.src);
  const edits = useDrawingEdits(element, pen);
  const editsWords = useEditsDescription(element);
  const editsId = editsWords !== '' ? `${element.id}-edits` : undefined;
  const media =
    element.video !== undefined ? (
      <BoardVideo id={element.id} src={resolveAssetUrl(element.video)} poster={src} crop={crop} />
    ) : (
      <>
        <img key={pictures?.turn} loading={plain ? undefined : 'lazy'} src={src} alt="" draggable={false} style={crop} {...pictures?.img} />
        {pictures?.leaving}
      </>
    );
  const target = element.href !== undefined ? boardLinkTarget(element.href) : undefined;
  const alt = imageAltText(element);
  const notDrawn = sketchNotDrawnWhy(element);
  const commenting = useTool((state) => state.commentMode);
  const askId = notDrawn !== undefined && !commenting && (maybeSession()?.canEdit ?? false) ? sketchAskId(element.id) : undefined;
  const current = useCurrentItemHints((state) => state.id === element.id);
  const parts = current ? screenSketchSummary(element) : '';
  const partsId = parts !== '' ? sketchPartsId(element.id) : undefined;
  const describedBy = [partsId, editsId, item['aria-describedby'], askId].filter((id) => id !== undefined).join(' ');
  return (
    <div
      {...item}
      {...(describedBy !== '' ? { 'aria-describedby': describedBy } : {})}
      ref={view}
      data-wb-layer-preview={moving ? '' : undefined}
      className={plain ? 'wb-el wb-image wb-image-plain' : 'wb-el wb-image'}
      style={style}
      {...(element.video !== undefined ? { onPointerDownCapture: (event: ReactPointerEvent<HTMLDivElement>) => watchVideoPress(event, element.id) } : {})}
    >
      {edits.unders.map((under) => (
        <LayerUnderView key={under.layer} look={look} under={under} pen={pen} crop={crop} moving={!!moving} />
      ))}
      <div className="wb-image-clip" style={edits.clipStyle}>
        {media}
      </div>
      {edits.over}
      {editsId !== undefined ? (
        <span id={editsId} hidden>
          {editsWords}
        </span>
      ) : null}
      {plain ? <PaintingFrame element={element} /> : null}
      {element.sketch !== undefined ? <SketchWords element={element} style={pictures?.look} scheme={scheme} /> : null}
      {partsId !== undefined ? <span id={partsId} hidden>{parts}</span> : null}
      {notDrawn !== undefined ? (
        <div className="wb-sketch-not-drawn" aria-hidden="true">
          <span>{sketchNotDrawnText(notDrawn)}</span>
          {askId !== undefined ? <span id={askId}>{sketchAskText(notDrawn)}</span> : null}
        </div>
      ) : null}
      {plain ? null : (
        <>
          <span className="wb-tape wb-tape-l" aria-hidden="true" />
          <span className="wb-tape wb-tape-r" aria-hidden="true" />
        </>
      )}
      {target !== undefined ? (
        <PassiveLink href={target} link={element.href} className="wb-image-link" aria-label={boardLinkElement(element.href!) !== undefined ? uiText('Go to the linked item') : uiFormat`Open ${linkDisplayUrl(target)}`}>
          <span className="wb-image-go" data-wb-opens="" aria-hidden="true">
            <ArrowUpRight size={14} />
          </span>
        </PassiveLink>
      ) : null}
      {alt !== '' ? (
        <span className="wb-alt" aria-hidden="true" style={{ '--wb-alt-down': `${rotatedBoundingBox(element, elementTurn(element)).h / 2}px` } as ViewStyle}>
          {alt}
        </span>
      ) : null}
    </div>
  );
});

/** Props of {@link BoardVideo}. */
interface BoardVideoProps {
  id: ElementId;
  src: string;
  poster: string;
  crop: ViewStyle | undefined;
}

/** How far a press may move and still be a click on a video, px. */
const VIDEO_CLICK_SLOP = 4;

/**
 * Watches a press on video `id` (in the capture phase, before the press
 * selects it) and, when it is let go in place, plays, pauses or resumes the
 * video as {@link videoPressAction} says. The press still selects and drags
 * the item as usual.
 */
function watchVideoPress(event: ReactPointerEvent<HTMLElement>, id: ElementId): void {
  if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey) return;
  const tool = useTool.getState();
  if (effectiveTool(tool) !== 'select' || tool.commentMode) return;
  const target = event.target;
  if (!(target instanceof Element) || target.closest('[data-wb-chrome],[data-no-pan],.wb-image-link') !== null) return;
  const selected = useSelection.getState().ids;
  const action = videoPressAction({
    onPlayButton: target.closest(`[${VIDEO_PLAY_ATTRIBUTE}]`) !== null,
    viewer: !(maybeSession()?.canEdit ?? false),
    started: useVideoPlayback.getState().playing === id,
    alone: selected.length === 1 && selected[0] === id,
  });
  if (action === undefined) return;
  const start = { x: event.clientX, y: event.clientY, pointer: event.pointerId };
  const end = (): void => {
    removeEventListener('pointerup', up, true);
    removeEventListener('pointercancel', cancel, true);
  };
  const cancel = (next: PointerEvent): void => {
    if (next.pointerId === start.pointer) end();
  };
  const up = (next: PointerEvent): void => {
    if (next.pointerId !== start.pointer) return;
    end();
    if (Math.hypot(next.clientX - start.x, next.clientY - start.y) > VIDEO_CLICK_SLOP) return;
    // Synchronously, so the video starts inside the gesture (some browsers only play sound then).
    flushSync(() => runVideoPress(id, action));
  };
  addEventListener('pointerup', up, true);
  addEventListener('pointercancel', cancel, true);
}

/**
 * A board video: its first frame (the picture) with a play button. While
 * playing (one video at a time, with sound, looping) the `<video>` covers
 * the picture; stopping removes it, back to the first frame. It stops when
 * it leaves the view, while it is cropped, and when it leaves the board.
 */
function BoardVideo({ id, src, poster, crop }: BoardVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const unmounted = useRef(false);
  const asked = useVideoPlayback((state) => state.playing === id);
  const paused = useVideoPlayback((state) => state.playing === id && state.paused);
  const muted = useVideoPlayback((state) => state.playing === id && state.muted);
  const off = useSelection((state) => state.cropping === id);
  const zoom = useCamera((state) => state.camera.zoom);
  const coarse = useCoarsePointer();
  const viewer = !(maybeSession()?.canEdit ?? false);
  const [frame, setFrame] = useState(0);

  // Leaving the board stops it, without a word.
  useLayoutEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      if (useVideoPlayback.getState().playing === id) useVideoPlayback.setState({ playing: null, paused: false, muted: false });
    };
  }, [id]);

  // Cropping stops it.
  useEffect(() => {
    if (off) stopVideo(id);
  }, [off, id]);

  // Starting and stopping are announced (unless a stop showed its own notice).
  useEffect(() => {
    if (!asked) return undefined;
    announce(uiText('Playing video.'));
    return () => {
      const told = takeToldStop();
      if (!told && !unmounted.current) announce(uiText('Stopped video.'));
    };
  }, [asked]);
  const wasPaused = useRef(paused);
  useEffect(() => {
    if (asked && paused !== wasPaused.current) announce(paused ? uiText('Paused video.') : uiText('Playing video.'));
    wasPaused.current = paused;
  }, [asked, paused]);

  // Plays, pauses and resumes; a stop leaves the video at its start and lets go of the file.
  useLayoutEffect(() => {
    const video = ref.current;
    if (!asked || !video) return undefined;
    return () => {
      video.pause();
      video.currentTime = 0;
      video.removeAttribute('src');
      video.load();
    };
  }, [asked, src]);
  // The selection bar's controls read and move its clock.
  useLayoutEffect(() => {
    const video = ref.current;
    return asked && video ? attachVideoClock(id, video) : undefined;
  }, [asked, id, src]);
  useLayoutEffect(() => {
    const video = ref.current;
    if (!asked || !video) return;
    video.muted = muted;
    if (paused) video.pause();
    else if (video.paused) void Promise.resolve(video.play()).catch(() => undefined);
  }, [asked, paused, muted, src]);

  // Leaving the view stops it.
  useEffect(() => {
    const node = asked ? ref.current?.closest('.wb-el') : null;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries[entries.length - 1]?.isIntersecting === false) stopVideo(id);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [asked, id]);

  // The play button's size follows the video's size on screen.
  useLayoutEffect(() => {
    const node = frameRef.current;
    if (!node) return undefined;
    const measure = () => setFrame(Math.min(node.offsetWidth, node.offsetHeight));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const failToLoad = () => {
    stopVideo(id, true);
    notify(uiText('This video couldn\u2019t be loaded, so only its still is shown.'));
  };
  const mode: VideoPlayMode = asked && !paused ? 'playing' : viewer ? 'sign' : 'pressable';
  const size = videoPlayButtonSize(frame * zoom, coarse && !viewer);
  const side = size !== undefined ? VIDEO_PLAY_BUTTON_PX[size] / zoom : 0;
  return (
    <>
      <img src={poster} alt="" draggable={false} style={crop} />
      {asked ? (
        <video
          ref={ref}
          className="wb-video"
          src={src}
          loop
          playsInline
          preload="auto"
          disablePictureInPicture
          disableRemotePlayback
          aria-label={uiText("Video")}
          onError={failToLoad}
          style={crop}
        />
      ) : null}
      <div ref={frameRef} className="wb-video-overlay">
        {off || size === undefined ? null : (
          <span className="wb-video-play" aria-hidden="true" {...{ [VIDEO_PLAY_ATTRIBUTE]: mode }} style={{ width: side, height: side }}>
            <Play size={side * 0.44} fill="currentColor" strokeWidth={0} />
          </span>
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------------ */
/* Sticker                                                                  */
/* ------------------------------------------------------------------------ */

/** The name of whoever placed a face sticker: the viewer, a peer, or "Someone". */
function useFaceName(authorId: string | undefined): string {
  const peer = usePresence((state) => (authorId === undefined ? undefined : state.peers.get(authorId)?.name));
  if (authorId === undefined) return uiText('Someone');
  const viewer = maybeSession()?.viewer;
  return viewer && viewer.id === authorId ? viewer.name : (peer ?? uiText('Someone'));
}

/** A sticker: an emoji, an icon from the catalog, or the face of whoever placed it (a vote). */
export const StickerView = memo(function StickerView({ element }: { element: StickerElement }) {
  const item = useItemProps(element);
  const featured = useIsFeatured(element.id);
  const face = element.art === FACE_STICKER_ART;
  const name = useFaceName(face ? element.authorId : undefined);
  const size = Math.min(element.w, element.h) * STICKER_ART_SHARE;
  const play = useStickerPlay(element);
  const drawing = stickerDrawingOf(element);
  const emoji = drawing === undefined ? stickerEmoji(element) : undefined;
  const eyes = stickerEyes(emoji);
  const arriving = useStickerArriving(element.id);
  const round = useStickerParty((state) => state.playing.get(element.id));
  const style: ViewStyle = { left: element.x, top: element.y, width: element.w, height: element.h, ...rotationStyle(element) };
  return (
    <div
      {...item}
      className="wb-el wb-sticker"
      style={style}
      title={face ? name : stickerLabel(element)}
    >
      {emoji !== undefined && eyes !== undefined ? (
        <GazingSticker element={element} emoji={emoji} eyes={eyes} size={size} play={play} />
      ) : (
        <StickerGlyph
          {...(element.art !== undefined ? { art: element.art } : {})}
          glyph={element.glyph}
          drawing={drawing}
          {...(face ? { who: { id: element.authorId ?? '', name } } : {})}
          size={size}
          play={play}
          move={arriving ? 'arrive' : round !== undefined ? 'move' : undefined}
          moveKey={round ?? 0}
          onMoved={() => (arriving ? stickerArrived(element.id) : round !== undefined && stickerPlayed(element.id, round))}
          gazeAt={element}
        />
      )}
      {face ? <span className="wb-sr">{uiText("Placed by")} {name}</span> : null}
      {face && featured ? (
        <span className="wb-by-chip" data-wb-chrome="" dir="auto" aria-hidden="true">
          {name}
        </span>
      ) : null}
    </div>
  );
});
