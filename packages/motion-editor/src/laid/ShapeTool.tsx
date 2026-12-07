/**
 * Add shape: a rectangle, an ellipse, a line or an arrow drawn on the picture at the playhead, or a photo or a video
 * from a file laid over it. In the editing tools under the stage; without them, on the toolbar.
 */

import { useRef, type ReactElement } from 'react';
import { ArrowUpRight, Circle, Image, Minus, Shapes, Square, Video } from 'lucide-react';
import { Menu, MenuItem, MenuSeparator } from '@openartifactsai/ui';
import { ToolButton } from '@openartifactsai/editor-kit/react';
import type { LaidShape } from '@openartifactsai/motion-core';
import { useFloatingTools } from '../timeline/strip-fit.ts';
import { usePopupSide } from '../transport/placement.ts';
import { useToolbarPlace } from '../transport/Transport.tsx';
import { useWorking } from '../stores/working.ts';
import { addMediaFile, addShape } from './add.ts';
import * as words from './words.ts';

const SHAPE_ICONS: Record<LaidShape, ReactElement> = {
  rect: <Square className="size-4" />,
  oval: <Circle className="size-4" />,
  line: <Minus className="size-4" />,
  arrow: <ArrowUpRight className="size-4" />,
};
const SHAPES: readonly LaidShape[] = ['rect', 'oval', 'line', 'arrow'];

/** The tool's menu; `off` says why it cannot be used now. */
export function ShapeMenu({ off, side = 'top' }: { off: string | null; side?: 'top' | 'bottom' }): ReactElement {
  const photo = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLInputElement>(null);
  const take = (input: HTMLInputElement | null, kind: 'photo' | 'video'): void => {
    const file = input?.files?.[0];
    if (input !== null) input.value = '';
    if (file !== undefined) void addMediaFile(file, kind);
  };
  const tip = off === null ? words.ADD_SHAPE : `${words.ADD_SHAPE}. ${off}`;
  const trigger = (
    <ToolButton label={words.ADD_SHAPE} tip={tip} tipSide={side} size="lg" aria-disabled={off !== null || undefined} className="aria-disabled:opacity-40" icon={<Shapes />} data-laid-add="" />
  );
  return (
    <>
      {off !== null ? (
        trigger
      ) : (
        <Menu side={side} trigger={trigger}>
          {SHAPES.map((shape) => (
            <MenuItem key={shape} icon={SHAPE_ICONS[shape]} onSelect={() => void addShape(shape)}>
              {words.SHAPE_NAMES[shape]}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem icon={<Image className="size-4" />} onSelect={() => photo.current?.click()}>
            {words.ADD_PHOTO}
          </MenuItem>
          <MenuItem icon={<Video className="size-4" />} onSelect={() => video.current?.click()}>
            {words.ADD_VIDEO_OVER}
          </MenuItem>
        </Menu>
      )}
      <input ref={photo} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden data-laid-photo-file="" onChange={(event) => take(event.currentTarget, 'photo')} />
      <input ref={video} type="file" accept="video/mp4,video/webm" hidden data-laid-video-file="" onChange={(event) => take(event.currentTarget, 'video')} />
    </>
  );
}

/** On the toolbar, while there are no editing tools under the stage. */
export function ShapeToolbarItem(): ReactElement | null {
  const writable = useWorking((s) => s.readOnlyReason === null);
  const side = usePopupSide();
  const floating = useFloatingTools();
  const filmMode = useToolbarPlace() === 'top' && floating;
  if (!writable || filmMode) return null;
  return <ShapeMenu off={null} side={side} />;
}
