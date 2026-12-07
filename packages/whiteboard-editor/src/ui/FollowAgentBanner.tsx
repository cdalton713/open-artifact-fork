/**
 * The banner while the agent works on the board (see
 * `services/follow-agent.ts`): "Following the agent" with Stop at the top
 * while the camera follows its new work, and a pill on the side where new
 * work lies out of view, with "{n} new" to go there and Hide.
 */

import type { ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, X } from 'lucide-react';
import type { Heading } from '@openartifactsai/editor-kit';
import { cn } from '@openartifactsai/ui';
import { FOLLOW_AGENT_LABELS as WORDS } from '../lib/follow-agent.ts';
import { dismissAgentWork, FOLLOW_AGENT_ATTRIBUTE, showAgentWork, stopFollowingAgent, useFollowAgent } from '../services/follow-agent.ts';
import { useCamera } from '../state/camera.ts';
import { Card, ChromeButton, Tip } from './chrome.tsx';

const ARROWS = { n: ArrowUp, e: ArrowRight, s: ArrowDown, w: ArrowLeft } as const;

/** Where the pill sits for each side. */
const PILL_PLACE: Record<Exclude<Heading, 'n'>, string> = {
  s: 'absolute inset-x-0 mx-auto w-max',
  e: 'absolute right-4 top-1/2 -translate-y-1/2',
  w: 'absolute left-4 top-1/2 -translate-y-1/2',
};

const mark = { [FOLLOW_AGENT_ATTRIBUTE]: '' };

function NewWorkPill({ unseen, heading, edge, className, bottom }: { unseen: number; heading: Heading; edge: Heading; className?: string; bottom?: number }): ReactNode {
  const Arrow = ARROWS[heading];
  const tipSide = edge === 'n' ? 'bottom' : 'top';
  return (
    <div
      {...mark}
      role="group"
      aria-label={WORDS.chip}
      data-heading={edge}
      data-wb-chrome=""
      className={cn('pointer-events-auto flex items-center gap-0.5 rounded-full bg-chrome-accent p-[3px] text-[13px] text-white shadow-chrome', className)}
      style={bottom === undefined ? undefined : { bottom }}
    >
      <Tip label={WORDS.go(unseen, heading)} side={tipSide}>
        <ChromeButton className="rounded-full text-inherit hover:bg-white/15" onClick={showAgentWork}>
          <Arrow aria-hidden="true" />
          {WORDS.count(unseen)}
        </ChromeButton>
      </Tip>
      <Tip label={WORDS.hideTip} side={tipSide}>
        <ChromeButton square className="rounded-full text-inherit hover:bg-white/15" aria-label={WORDS.hide} onClick={dismissAgentWork}>
          <X aria-hidden="true" />
        </ChromeButton>
      </Tip>
    </div>
  );
}

export function FollowAgentBanner(): ReactNode {
  const { following, unseen, heading, edge } = useFollowAgent();
  const bottom = useCamera((state) => state.insets.bottom);
  if (!following && unseen === 0) return null;
  const pill = unseen > 0 ? <NewWorkPill unseen={unseen} heading={heading} edge={edge} /> : null;
  return (
    <div className="pointer-events-none absolute inset-0 z-30" data-wb-follow-agent-banner="">
      <div className="absolute inset-x-0 top-[calc(12px+env(safe-area-inset-top,0px))] flex flex-col items-center gap-2">
        {following && (
          <Card {...mark} role="group" aria-label={WORDS.following} className="pointer-events-auto flex items-center gap-2 py-1 pl-3 pr-1 text-[13px]">
            <i aria-hidden="true" className="size-2 rounded-full bg-chrome-accent" />
            <span>{WORDS.following}</span>
            <Tip label={WORDS.stopTip} shortcut="esc" side="bottom">
              <ChromeButton onClick={() => stopFollowingAgent()}>
                <X aria-hidden="true" />
                {WORDS.stop}
              </ChromeButton>
            </Tip>
          </Card>
        )}
        {edge === 'n' && pill}
      </div>
      {unseen > 0 && edge !== 'n' && <NewWorkPill unseen={unseen} heading={heading} edge={edge} className={PILL_PLACE[edge]} bottom={edge === 's' ? bottom : undefined} />}
    </div>
  );
}
