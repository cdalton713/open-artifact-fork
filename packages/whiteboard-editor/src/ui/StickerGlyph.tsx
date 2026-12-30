/**
 * How a sticker's art is drawn, in the picker and on the board:
 *
 * - the face sticker: the placer's avatar (initials on their color);
 * - an icon sticker: its lucide icon as a two-plate print, an indigo line
 *   over colour set a little off (`lib/sticker-icon-picture.ts`), which
 *   makes its move (`lib/sticker-icon-moves.ts`) on hover in the picker and
 *   when the board plays it (`move`);
 * - an emoji (named or bare): Noto's still art (`lib/noto-emoji.ts`); the
 *   animation where Noto animates it only on hover in the picker
 *   (`animate`) and once when the shared timer ends (`play`); the system
 *   emoji font when the art does not load;
 * - a sticker with a picture of its own: `ui/DrawnSticker.tsx`.
 *
 * Each sits on a white die-cut rim (`.wb-sticker-art`) so it reads as a
 * sticker on any background. Sizes follow the font size (`1em` = the art).
 */

import { useState } from 'react';
import { FACE_STICKER_ART, iconStickerOf, isEmojiStickerArt, STICKER_EMOJI, type StickerDrawing } from '@openartifactsai/whiteboard-core';
import { notoEmojiArt } from '../lib/noto-emoji.ts';
import { avatarColor, avatarInk, initialsOf } from '../lib/avatar.ts';
import { iconStickerMove } from '../lib/sticker-icon-moves.ts';
import { iconStickerPicture } from '../lib/sticker-icon-picture.ts';
import type { GazePlace } from '../services/sticker-gaze.ts';
import { DrawnSticker, PictureSticker } from './DrawnSticker.tsx';

/** Props of {@link StickerGlyph}. */
export interface StickerGlyphProps {
  /** A catalog key or the face art; absent for a bare emoji. */
  art?: string;
  /** The emoji glyph (bare emoji stickers, and the fallback of catalog keys). */
  glyph?: string | undefined;
  /** A picture of its own, drawn in place of the art. */
  drawing?: StickerDrawing | undefined;
  /** For the face sticker: whose face. */
  who?: { id: string; name: string };
  /** Size in CSS pixels (sets the font size). */
  size: number;
  /** When an animated emoji plays: on hover (the picker) or never (the board: still art). */
  animate?: 'hover' | 'never';
  /** A one-shot animation to show in place of the still art (an object URL; see `lib/sticker-party.ts`). */
  play?: string | undefined;
  /** For a sticker drawn from marks: plays once when set (draws in then moves, or only moves); a new `moveKey` plays it again. */
  move?: 'arrive' | 'move' | undefined;
  moveKey?: number;
  /** It finished that play. */
  onMoved?: () => void;
  /** For a sticker drawn from marks: where it is on the board, when its eyes should look at the pointer. */
  gazeAt?: GazePlace | undefined;
  /** An emoji's still art, when it is not the whole of Noto's (its face without the eyes; see `lib/sticker-eyes.ts`). */
  still?: string | undefined;
  className?: string;
}

/** Draws one sticker's art. */
export function StickerGlyph({ art, glyph, drawing, who, size, className, animate = 'never', play, still, move, moveKey = 0, onMoved, gazeAt }: StickerGlyphProps) {
  const played = { size, play: move, playKey: moveKey, hoverMove: animate === 'hover', onPlayed: onMoved, gazeAt, className };
  if (drawing !== undefined) return <DrawnSticker drawing={drawing} {...played} />;
  const style = { fontSize: size, width: size, height: size };
  if (art === FACE_STICKER_ART) {
    const name = who?.name ?? '?';
    const color = avatarColor(who?.id ?? name);
    return (
      <span className={`wb-sticker-art wb-sticker-face ${className ?? ''}`} style={style} aria-hidden="true">
        <span style={{ background: color, color: avatarInk(color) }}>{initialsOf(name)}</span>
      </span>
    );
  }
  const icon = iconStickerOf(art);
  const picture = icon ? iconStickerPicture(icon.icon) : undefined;
  if (icon && picture) return <PictureSticker picture={picture} move={iconStickerMove(icon.icon)} icon={icon.icon} {...played} />;
  const emoji = art !== undefined && isEmojiStickerArt(art) ? STICKER_EMOJI[art] : (glyph ?? icon?.glyph ?? '⭐');
  return <EmojiGlyph emoji={emoji} style={style} animate={animate} play={play} still={still} className={className} />;
}

/** An emoji in Noto's art; the system font when the art fails to load. */
function EmojiGlyph({
  emoji,
  style,
  animate,
  play,
  still,
  className,
}: {
  emoji: string;
  style: { fontSize: number; width: number; height: number };
  animate: 'hover' | 'never';
  play: string | undefined;
  still: string | undefined;
  className: string | undefined;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const art = notoEmojiArt(emoji);
  const hovering = art?.animated !== undefined && animate === 'hover' && hovered;
  const src = art === undefined ? undefined : (play ?? (hovering ? art.animated! : (still ?? art.svg)));
  const hover = animate === 'hover' ? { onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) } : {};
  if (src === undefined || failed === src) {
    return (
      <span className={`wb-sticker-art wb-sticker-emoji ${className ?? ''}`} style={style} aria-hidden="true" {...hover}>
        {emoji}
      </span>
    );
  }
  return (
    <span className={`wb-sticker-art wb-sticker-noto ${className ?? ''}`} style={style} aria-hidden="true" {...hover}>
      <img src={src} alt="" draggable={false} decoding={src === still ? 'sync' : 'async'} onError={() => setFailed(src)} />
    </span>
  );
}
