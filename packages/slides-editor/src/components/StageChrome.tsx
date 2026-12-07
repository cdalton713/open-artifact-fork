/**
 * The controls floating over the stage (or the grid and canvas views): a card
 * with Add slide and View at the top-left when the rail does not show them,
 * a card with Download, Present, properties and zoom at the top-right, and, while a
 * slide is on stage, the insert toolbar at the bottom (with Comment) and the
 * text format strip next to the selected text. A deck without slides keeps
 * the bottom toolbar where one can be added: the Ask field, and the insert
 * tools waiting for a slide.
 *
 * The layer itself lets pointer events through; only the cards take them.
 */

import { useEffect, type ReactNode } from 'react';
import { useDeck } from '../state/deck.ts';
import { useAgent } from '../services/agent.ts';
import { canComment, useComments } from '../services/comments.ts';
import { canChange } from '../services/commands.ts';
import { EMPTY_DECK_INSERT } from '../lib/empty-deck.ts';
import { watchDraftHere } from '../services/draft-here.ts';
import { EndCard } from './EndCard.tsx';
import { FormatBar } from './FormatBar.tsx';
import { TextLinkCard } from './TextLinkCard.tsx';
import { FootToolbar } from './FootToolbar.tsx';
import { FollowingPill, PresenceCard } from './Presence.tsx';
import { StartCard } from './StartCard.tsx';

/** Gap between the floating cards and the stage's edges, px. */
export const CHROME_INSET = 12;

/** Height of the top cards and the bottom toolbar, px. */
export const CHROME_CARD = 40;

/** Room the top cards take from the stage (inset, card, gap), px. */
export const CHROME_TOP = CHROME_INSET + CHROME_CARD + 8;

/** Room the bottom toolbar takes from the stage (gap, toolbar, inset), px. */
export const CHROME_BOTTOM = 8 + CHROME_CARD + CHROME_INSET;

/** Props of {@link FootRow}. */
interface FootRowProps {
  editing: boolean;
  ask: boolean;
  comment: boolean;
  insertBlocked?: string;
}

/** The bottom of the stage: the toolbar, centred. */
function FootRow({ editing, ask, comment, insertBlocked }: FootRowProps): ReactNode {
  return (
    <div data-open-artifacts-foot-row="" className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-3">
      <div className="flex min-w-0 max-w-full">
        <FootToolbar editing={editing} ask={ask} comment={comment} insertBlocked={insertBlocked} />
      </div>
    </div>
  );
}

/** Props of {@link StageChrome}. */
export interface StageChromeProps {
  /** A slide is on stage (the bottom toolbar and the zoom show). */
  onStage: boolean;
  /** Show Add slide and View at the top-left (the rail is hidden or another view is up; not on an empty deck, where nothing in it applies yet). */
  startCard: boolean;
  /** The edit view of a deck without slides, where one can be added: the bottom toolbar shows. */
  emptyDeck?: boolean;
}

/** The floating layer. */
export function StageChrome({ onStage, startCard, emptyDeck = false }: StageChromeProps): ReactNode {
  const readOnly = useDeck((s) => s.readOnly);
  const agentAvailable = useAgent((s) => s.status.available);
  // The comments store is available once its host answers; canComment says whether this viewer may write.
  const comment = useComments((s) => s.available) && canComment();
  const editing = !readOnly && canChange();
  // Landing on the slide that holds the unsent comment says so.
  useEffect(() => (onStage ? watchDraftHere() : undefined), [onStage]);
  return (
    <>
      {startCard ? (
        <div className="pointer-events-none absolute left-3 top-3 z-10 flex">
          <StartCard />
        </div>
      ) : null}
      <div className="pointer-events-none absolute right-3 top-3 z-10 flex gap-1">
        <PresenceCard />
        <EndCard onStage={onStage} />
      </div>
      <FollowingPill />
      {onStage || emptyDeck ? <FootRow editing={editing} ask={agentAvailable && !readOnly} comment={comment && onStage} insertBlocked={onStage ? undefined : EMPTY_DECK_INSERT} /> : null}
      {onStage ? (
        <>
          <FormatBar />
          <TextLinkCard />
        </>
      ) : null}
    </>
  );
}
