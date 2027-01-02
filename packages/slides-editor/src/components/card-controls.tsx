/** What can be done with the artifact card that is the one thing selected: in the format bar, and for Properties to offer. */

import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { ArtifactNameButton, CardControls, FoldGroup, TipButton } from '@openartifactsai/editor-kit/react';
import { isLocked, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';
import { artifactName } from '../lib/artifact-words.ts';
import type { CardOffers } from '../lib/card-offers.ts';
import { cardAt, previewAllowed, type CardNode } from '../lib/cards.ts';
import { LOCKED_REFUSAL } from '../lib/locks.ts';
import { toggleCover, useCoverShown } from '../services/card-cover.ts';
import { displayCard, switchCardDisplay, useCardInfo } from '../services/linked-artifacts.ts';
import { openAddress } from '../services/location.ts';
import { makeCardSlide, offersOf } from '../services/whole-slide.ts';

export const CARD_WORDS = {
  page: uiText('Show in page'),
  card: uiText('Show as card'),
  cover: uiText('Show cover only'),
  slide: uiText('Make it a slide'),
  editCover: uiText('Edit cover'),
  coverTip: uiText('The cover shows where the artifact can\u2019t appear.'),
  edits: uiText('Allow edits'),
  editing: {
    none: uiText('View only here'),
    words: uiText('People with edit access can double-click text here to change it.'),
    all: uiText('People with edit access can edit it here.'),
  },
};

export interface SelectedCard {
  slide: Slide;
  path: NodePath;
  card: CardNode;
  offers: CardOffers;
}

/** The artifact card at the only one of `paths`, with what it offers now. */
export function useSelectedCard(slide: Slide | null, paths: readonly NodePath[]): SelectedCard | undefined {
  const path = paths.length === 1 ? paths[0] : undefined;
  const card = slide && path ? cardAt(slide, path) : undefined;
  useCardInfo(card?.artifact.href);
  return slide && path && card ? { slide, path, card, offers: offersOf(card, !previewAllowed(slide)) } : undefined;
}

/** Whether the format bar has a control for it. */
export const hasCardControls = ({ offers }: SelectedCard): boolean => Boolean(offers.opens || offers.slide || offers.cover || offers.display);

/** Opens the artifact, makes it a slide or shows its cover, shows it live or as a card, and lets people edit it there. */
export function CardGroup({ slide, path, card, offers }: SelectedCard): ReactNode {
  const info = useCardInfo(card.artifact.href);
  const coverShown = useCoverShown(path);
  const locked = isLocked(slide, path);
  const reason = locked ? LOCKED_REFUSAL : undefined;
  const { opens } = offers;
  const words = { ...CARD_WORDS, card: offers.ownCover ? CARD_WORDS.cover : CARD_WORDS.card };
  return (
    <FoldGroup>
      {opens && offers.whole ? <ArtifactNameButton type={info?.type} name={artifactName(info)} onOpen={() => openAddress(opens)} /> : null}
      {opens && !offers.whole ? (
        <TipButton tip={uiText('Open link')} square aria-label={uiText('Open link')} onClick={() => openAddress(opens)}>
          <ArrowUpRight className="size-4" strokeWidth={1.75} />
        </TipButton>
      ) : null}
      {offers.slide ? (
        <TipButton tip={reason ?? words.slide} aria-label={words.slide} disabled={locked} onClick={() => makeCardSlide(slide.id, path)}>
          {words.slide}
        </TipButton>
      ) : null}
      {offers.cover ? (
        <TipButton tip={words.coverTip} pressed={coverShown} onClick={() => toggleCover(slide.id, path)}>
          {words.editCover}
        </TipButton>
      ) : null}
      {offers.display ? (
        <CardControls
          live={offers.live}
          type={info?.type}
          offersEdits={offers.edits}
          editable={card.artifact.live === 'edit'}
          words={words}
          disabled={locked}
          reason={reason}
          displayTip={offers.live ? words.card : words.page}
          onDisplay={() => switchCardDisplay(slide.id, path, card)}
          onEdits={() => displayCard(slide.id, path, card, card.artifact.live === 'edit' ? 'read' : 'edit')}
        />
      ) : null}
    </FoldGroup>
  );
}
