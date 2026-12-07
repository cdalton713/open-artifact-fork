import type { ReactElement } from 'react';
import { Clapperboard, Film, ImageIcon, Trash2 } from 'lucide-react';
import { isPhotoSceneId, splitGoesOn } from '@openartifactsai/motion-core';
import { ToolButton } from '@openartifactsai/editor-kit/react';
import { MenuItem } from '@openartifactsai/ui';
import type { SceneMenuContext } from '../timeline/scene-menu.ts';
import { useWorking } from '../stores/working.ts';
import { toolbarPlace, usePopupSide, useToolbarWidths } from '../transport/placement.ts';
import { useUi } from '../stores/ui.ts';
import { useFloatingTools } from '../timeline/strip-fit.ts';
import { clockParts } from '../recut/actions.ts';
import { addPhotoAvailable } from './add-media.ts';
import { addVideoAvailable, filmIsBlank, openAddPhoto, openAddVideo } from './add-video.ts';
import { AddVideoDialog } from './AddVideoDialog.tsx';
import { canRemoveVideo, removeVideo } from './remove-video.ts';
import { useFilmDocuments } from './scene-clip.ts';
import * as words from './words.ts';

/** Whether the editing tools under the stage are showing (they hold "Add video or photo" for a film with scenes). */
function useToolsUnderStage(): boolean {
  const fullscreen = useUi((s) => s.fullscreen);
  const place = useToolbarWidths((widths) => toolbarPlace(widths, fullscreen));
  const floating = useFloatingTools();
  return floating && place === 'top';
}

/**
 * On the toolbar of a film with nothing in it yet: add a video or a photo to start from. When the tools under the
 * stage are hidden, a film with scenes gets "Add video or photo" here too, adding after the last scene. The dialog
 * lives here as well.
 */
export function AddVideoToolbar(): ReactElement {
  const documents = useFilmDocuments();
  useWorking((s) => s.readOnlyReason);
  const tipSide = usePopupSide();
  const underStage = useToolsUnderStage();
  const blank = filmIsBlank(documents);
  const offer = addVideoAvailable() && blank;
  const more = addVideoAvailable() && !blank && !underStage;
  return (
    <>
      {offer ? <ToolButton label={words.ADD_VIDEO} size="lg" tipSide={tipSide} icon={<Film />} onClick={() => openAddVideo(null)} /> : null}
      {more ? <ToolButton label={words.ADD_VIDEO_OR_PHOTO} size="lg" tipSide={tipSide} icon={<Clapperboard />} onClick={() => openAddVideo(null)} /> : null}
      {offer && addPhotoAvailable() ? <ToolButton label={words.ADD_PHOTO} size="lg" tipSide={tipSide} icon={<ImageIcon />} onClick={() => openAddPhoto(null)} /> : null}
      <AddVideoDialog />
    </>
  );
}

/** In a scene's menu: add a video right after this scene; on a split scene, only on its last piece. */
export function AddVideoMenuItem({ span }: SceneMenuContext): ReactElement | null {
  if (!addVideoAvailable() || splitGoesOn(clockParts(), span.index)) return null;
  return (
    <MenuItem icon={<Film className="size-4" />} onSelect={() => openAddVideo(span.key)}>
      {words.ADD_VIDEO_AFTER}
    </MenuItem>
  );
}

/** In a scene's menu: add a photo right after this scene; on a split scene, only on its last piece. */
export function AddPhotoMenuItem({ span }: SceneMenuContext): ReactElement | null {
  if (!addPhotoAvailable() || splitGoesOn(clockParts(), span.index)) return null;
  return (
    <MenuItem icon={<ImageIcon className="size-4" />} onSelect={() => openAddPhoto(span.key)}>
      {words.ADD_PHOTO_AFTER}
    </MenuItem>
  );
}

/** In the menu of a scene made from a video added here: take it back out (one undo step puts it back). */
export function RemoveVideoMenuItem({ span }: SceneMenuContext): ReactElement | null {
  const documents = useFilmDocuments();
  useWorking((s) => s.readOnlyReason);
  if (!canRemoveVideo(span.key, documents)) return null;
  const sceneId = span.key;
  return (
    <MenuItem icon={<Trash2 className="size-4" />} onSelect={() => sceneId !== null && removeVideo(sceneId)}>
      {isPhotoSceneId(sceneId ?? '') ? words.REMOVE_PHOTO : words.REMOVE_VIDEO}
    </MenuItem>
  );
}
