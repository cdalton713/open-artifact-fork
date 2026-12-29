/** Boxes standing in for videos and images being uploaded onto the canvas. */

import { uiText } from '../i18n/locale.ts';
import { useLiveCamera } from '../services/camera-frame.ts';
import { useDocument } from '../state/document.ts';
import { useVideoUploads } from '../services/videos.ts';

export function UploadBoxes() {
  const pending = useVideoUploads((s) => s.boxes);
  const undo = useDocument(s => s.undo);
  const boxes = pending.filter(box => box.id.startsWith('upload-') || undo.some(entry => entry.scope === 'canvas' && entry.upload === box.id));
  const camera = useLiveCamera(boxes.length > 0);
  if (!boxes.length) return null;
  return (
    <>
      {boxes.map((box) => (
        <div
          key={box.id}
          data-upload-box=""
          className="pointer-events-none absolute flex items-center justify-center rounded-md border border-dashed border-accent bg-accent/10 text-[12px] text-fg-subtle"
          style={{ left: box.x * camera.zoom + camera.x, top: box.y * camera.zoom + camera.y, width: box.w * camera.zoom, height: box.h * camera.zoom }}
        >
          {box.preview ? <img src={box.preview} alt="" className="size-full object-contain opacity-60" /> : uiText("Uploading\u2026")}
        </div>
      ))}
    </>
  );
}
