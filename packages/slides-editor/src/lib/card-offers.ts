/** Which controls an artifact card has while it is the one thing selected, in the format bar and in Properties. */

import { canEditInCard } from '@openartifactsai/editor-kit/card-in-use';
import type { LinkedArtifact } from '@openartifactsai/runtime';
import { cardLink } from '@openartifactsai/slides-core';
import { isStandardFace } from './card-face.ts';
import { cardDestination, coversSlide, placeIn, showsLive, type CardHost, type CardNode } from './cards.ts';

export interface CardOffers {
  live: boolean;
  /** The card lies over the whole slide. */
  whole: boolean;
  /** Where its artifact opens. */
  opens: string | undefined;
  /** It can become a slide of its own. */
  slide: boolean;
  /** The cover under the live artifact can be shown, to change it. */
  cover: boolean;
  /** It can change between live and a card. */
  display: boolean;
  /** Shown as a card it keeps the cover a person made for it. */
  ownCover: boolean;
  /** People can be let edit the artifact there. */
  edits: boolean;
}

export interface CardSetting {
  host: CardHost | undefined;
  info: LinkedArtifact | undefined;
  /** The page can show live artifacts here at all. */
  embeds: boolean;
  /** Another embed is on the slide, which then shows no artifact live. */
  crowded: boolean;
}

export function cardOffers(card: CardNode, { host, info, embeds, crowded }: CardSetting): CardOffers {
  const { href, live: setting } = card.artifact;
  const live = setting !== undefined;
  const whole = coversSlide(card);
  const itself = host !== undefined && cardLink(href)?.id === host.self;
  const destination = cardDestination(card.artifact, host, info);
  const shows = embeds && destination?.frame !== undefined && !crowded;
  return {
    live,
    whole,
    opens: live && !(whole && crowded) ? destination?.href : undefined,
    slide: embeds && !whole && !itself && showsLive(info?.type),
    cover: shows && whole && live,
    display: live || shows,
    ownCover: !isStandardFace(card),
    edits: live && shows && canEditInCard(info?.type, placeIn(href)),
  };
}
