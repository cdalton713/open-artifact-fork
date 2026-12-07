import { useEffect, useRef, type ReactElement } from 'react';
import { TIMELINE_SETTINGS } from '@openartifactsai/motion-core';
import { LoaderCircle } from 'lucide-react';
import { AllComments, Announcer } from '@openartifactsai/editor-kit/react';
import { useAppPhase } from './app/start.ts';
import { OPEN_FAILED, OPENING } from './app/words.ts';
import { useAgentBadge } from './comments/CommentLayer.tsx';
import { filmComments } from './comments/comments.ts';
import { COMMENTS_HINT } from './comments/words.ts';
import { SidePanel } from './panels/SidePanel.tsx';
import { EditTools } from './edit-tools/EditTools.tsx';
import { Notices } from './player/Notices.tsx';
import { Player } from './player/Player.tsx';
import { useAutoplay } from './player/autoplay.ts';
import { useToastPlacement } from './player/toasts.ts';
import { SceneWords } from './reading/SceneWords.tsx';
import { Timeline } from './timeline/Timeline.tsx';
import { useFloatingTools, useStripFit } from './timeline/strip-fit.ts';
import { useStripGrowth } from './timeline/strip-height.ts';
import { useUi } from './stores/ui.ts';
import { setFullscreenTarget } from './transport/fullscreen.ts';
import { PlayRow } from './transport/PlayRow.tsx';
import { TopBars, Transport, useToolbarPlace, useToolbarRoom } from './transport/Transport.tsx';
import { SpokenLines } from './voiceover/SpokenLines.tsx';
import { RenameDialog } from './versions/RenameDialog.tsx';
import { ViewGrid } from './versions/ViewGrid.tsx';
import { ViewStrip } from './versions/ViewStrip.tsx';

/**
 * Film mode, with the floating tools on: the editing tools float under the stage and the play row sits over the
 * timeline, while the top bars have room (the actions bar stays on top). Otherwise, and in full screen, the one bar
 * at the bottom carries everything as before.
 */
function useFilmMode(): boolean {
  const floating = useFloatingTools();
  return useToolbarPlace() === 'top' && floating;
}

function VideoPage(): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const agent = useAgentBadge();
  const fullscreen = useUi((s) => s.fullscreen);
  useToolbarRoom(root);
  useToastPlacement();
  useAutoplay();
  useStripFit(root, stage, TIMELINE_SETTINGS.strip, fullscreen, useStripGrowth());
  const filmMode = useFilmMode();
  useEffect(() => {
    setFullscreenTarget(document.documentElement);
    return () => setFullscreenTarget(null);
  }, []);
  return (
    <div className="flex h-dvh w-full overflow-hidden bg-chrome text-chrome-fg">
      <main ref={root} className="relative flex min-w-0 flex-1 flex-col bg-chrome">
        <TopBars />
        <Notices />
        <ViewStrip />
        <div ref={stage} className="relative flex min-h-0 flex-1 flex-col">
          <Player />
          <ViewGrid />
        </div>
        {filmMode ? <EditTools /> : null}
        {filmMode ? <PlayRow /> : null}
        <Timeline />
        <Transport />
        <SceneWords />
        <SpokenLines />
      </main>
      <SidePanel />
      <AllComments comments={filmComments} agent={agent} top={8} hint={COMMENTS_HINT} />
      <Announcer />
      <RenameDialog />
    </div>
  );
}

export function App(): ReactElement {
  const phase = useAppPhase((s) => s.phase);
  const error = useAppPhase((s) => s.error);
  switch (phase) {
    case 'starting':
      return (
        <div role="status" className="flex h-dvh items-center justify-center gap-2 bg-chrome text-[13px] text-chrome-muted">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          {OPENING}
        </div>
      );
    case 'failed':
      return (
        <div role="alert" className="flex h-dvh flex-col items-center justify-center gap-1 bg-chrome px-6 text-center">
          <p className="text-[15px] font-medium">{OPEN_FAILED}</p>
          {error !== null ? <p className="text-[13px] text-chrome-muted">{error}</p> : null}
        </div>
      );
    case 'ready':
      return <VideoPage />;
    default: {
      const never: never = phase;
      return never;
    }
  }
}
