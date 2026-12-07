import { useEffect, type ReactElement, type ReactNode } from 'react';
import { Clapperboard, MessageSquarePlus, Scissors, Trash2 } from 'lucide-react';
import { ChromeButton, ChromeDivider, ToolButton } from '@openartifactsai/editor-kit/react';
import { addVideoAvailable, openAddVideo } from '../clips/add-video.ts';
import { splitBlock, splitBlockWords, splitScene } from '../clips/edits.ts';
import { isDrawnPart, recutSplitWhy, splitPart } from '../recut/trims.ts';
import { SPLIT_WHY } from '../recut/words.ts';
import { canRemoveVideo, removeVideo } from '../clips/remove-video.ts';
import { sceneClip } from '../clips/scene-clip.ts';
import { setCommentMode, useComments } from '../comments/comments.ts';
import { selectParts, useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { useWorking } from '../stores/working.ts';
import { partAt } from '../tweaks/scene-place.ts';
import { closeToolbarNote, placeNoteBox, placeToolbarNotes, showToolbarNote, underNote, undoNoteStep, useToolbarNotes } from './notes.ts';
import { useEditTools } from './slots.ts';
import * as words from './words.ts';

/** The Delete scene tool, where focus goes back after its note's Undo. */
const deleteTool = (): HTMLElement | null => document.querySelector<HTMLElement>(`[data-edit-tools] button[aria-label="${words.DELETE_SCENE}"]`);

/** A tool that says why it cannot be used, in its tip, and stays where focus can reach it. */
function Tool({ label, why, icon, onPress }: { label: string; why: string | null; icon: ReactNode; onPress: () => void }): ReactElement {
  return (
    <ToolButton
      label={label}
      tip={why === null ? label : `${label}. ${why}`}
      size="lg"
      aria-disabled={why !== null || undefined}
      className="aria-disabled:opacity-40"
      icon={icon}
      onClick={() => {
        if (why === null) onPress();
      }}
    />
  );
}

const NAVIGATION_KEY = /^(Tab|Arrow|Home|End|Page)/;

/**
 * The note over the tools: what was just done, and Undo. It stays while the person works elsewhere; pressing or
 * moving keyboard focus onto what it covers takes it away.
 */
function Note(): ReactElement | null {
  const note = useToolbarNotes((s) => s.note);
  useEffect(() => {
    if (note === null) return;
    let navigating = false;
    const close = (): void => closeToolbarNote(note.key);
    const pressed = (event: Event): void => {
      if (event.target instanceof Element && underNote(event.target)) close();
    };
    const keyed = (event: KeyboardEvent): void => {
      if (!NAVIGATION_KEY.test(event.key)) return;
      navigating = true;
      setTimeout(() => (navigating = false), 0);
    };
    const focused = (event: FocusEvent): void => {
      if (navigating && event.target instanceof Element && underNote(event.target)) close();
    };
    // Focus can come to rest under the note in other ways too (the page moves under it).
    const resting = setInterval(() => {
      const active = document.activeElement;
      if (document.hasFocus() && active !== null && active.matches(':focus-visible') && underNote(active)) close();
    }, 250);
    document.addEventListener('pointerdown', pressed, true);
    document.addEventListener('keydown', keyed, true);
    document.addEventListener('focusin', focused, true);
    return () => {
      clearInterval(resting);
      document.removeEventListener('pointerdown', pressed, true);
      document.removeEventListener('keydown', keyed, true);
      document.removeEventListener('focusin', focused, true);
    };
  }, [note]);
  if (note === null) return null;
  return (
    <div ref={placeNoteBox} role="status" className="flex items-center gap-2 rounded-xl bg-chrome px-3 py-1.5 text-xs shadow-chrome" data-toolbar-note="">
      <span>{note.text}</span>
      {note.action !== undefined ? <ChromeButton onClick={() => void undoNoteStep(note)}>{note.action}</ChromeButton> : null}
    </div>
  );
}

/**
 * Under the stage: add a video, the tools other parts add (titles, shapes), split and delete the scene at the
 * playhead, and comment. Each tool says why when it cannot be used now.
 */
export function EditTools(): ReactElement | null {
  const parts = useFilm(selectParts);
  const index = usePlayback((s) => partAt(parts, s.time));
  useFilm((s) => s.revision);
  const ready = useFilm((s) => s.stage === 'ready');
  const working = useWorking((s) => s.activity === 'working');
  const agent = useWorking((s) => s.name);
  const writable = useWorking((s) => s.readOnlyReason === null);
  const commenting = useComments((s) => s.on);
  const tools = useEditTools((s) => s.tools);
  const shown = writable && ready;
  useEffect(() => (shown ? placeToolbarNotes() : undefined), [shown]);
  if (!shown) return null;
  const sceneId = parts[index]?.key ?? null;
  const busy = working ? words.whileWorking(agent) : commenting ? words.WHILE_COMMENTING : null;
  const clip = sceneId === null ? null : sceneClip(sceneId);
  const block = sceneId === null || clip === null ? null : splitBlock(sceneId);
  const drawn = clip === null && isDrawnPart(index);
  const drawnWhy = drawn ? recutSplitWhy(index) : null;
  const splitWhy =
    busy ??
    (drawn
      ? drawnWhy === null
        ? null
        : SPLIT_WHY[drawnWhy]
      : clip === null
        ? words.ONLY_VIDEO_SPLITS
        : block === 'place'
          ? words.SPLIT_PLACE
          : block !== null
            ? splitBlockWords(block)
            : null);
  const deleteWhy =
    busy ?? (parts.length <= 1 ? words.ONE_SCENE_LEFT : sceneId === null || !canRemoveVideo(sceneId) ? words.askAgent(agent) : null);
  const addWhy = busy ?? (addVideoAvailable() ? null : words.askAgent(agent));
  return (
    <div className="pointer-events-none relative flex shrink-0 flex-col items-center pb-2" data-edit-tools-place="">
      {/* Over the tools without taking room, so the page does not move when it comes and goes. */}
      <div className="pointer-events-auto absolute bottom-full z-20 mb-1.5">
        <Note />
      </div>
      <div
        role="toolbar"
        aria-label={words.EDITING_TOOLS}
        className="pointer-events-auto flex h-9 items-center gap-0.5 rounded-xl bg-chrome px-1 shadow-chrome"
        data-edit-tools=""
      >
        <Tool label={words.ADD_VIDEO_OR_PHOTO} why={addWhy} icon={<Clapperboard />} onPress={() => openAddVideo(sceneId)} />
        {tools
          .filter((tool) => tool.shown())
          .map((tool) => (
            <span key={tool.id} className="contents">
              {tool.render({ off: busy })}
            </span>
          ))}
        <ChromeDivider />
        <Tool label={words.SPLIT_AT_PLAYHEAD} why={splitWhy} icon={<Scissors />} onPress={() => (drawn ? splitPart(index) : sceneId !== null && splitScene(sceneId))} />
        <Tool
          label={words.DELETE_SCENE}
          why={deleteWhy}
          icon={<Trash2 />}
          onPress={() => {
            if (sceneId !== null && removeVideo(sceneId)) showToolbarNote({ key: `deleted:${sceneId}`, text: words.SCENE_DELETED, action: words.UNDO, back: deleteTool });
          }}
        />
        <ChromeDivider />
        <ToolButton
          label={words.COMMENT}
          tip={words.COMMENT_TIP}
          size="lg"
          pressed={commenting}
          icon={<MessageSquarePlus />}
          onClick={() => setCommentMode(!commenting)}
        />
      </div>
    </div>
  );
}
