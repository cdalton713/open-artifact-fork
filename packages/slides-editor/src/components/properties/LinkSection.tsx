import { uiText } from '../../i18n/locale.ts';
import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { cardEditing } from '@openartifactsai/editor-kit/card-in-use';
import { Button } from '@openartifactsai/ui';
import { cardDestination, isCard, previewAllowed } from '../../lib/cards.ts';
import { toggleCover, useCoverShown } from '../../services/card-cover.ts';
import { cardHost, displayCard, switchCardDisplay, useCardInfo } from '../../services/linked-artifacts.ts';
import { makeCardSlide } from '../../services/whole-slide.ts';
import { CARD_WORDS, useSelectedCard } from '../card-controls.tsx';
import { targetLocked, type Target } from './shared.tsx';
import { Note, Row, Section, SwitchInput } from './kit.tsx';

export function LinkSection({ target }: { target: Target }): ReactNode {
  const node = target.nodes[0];
  const path = target.paths[0];
  const selected = useSelectedCard(target.slide, target.paths);
  const info = useCardInfo(isCard(node) ? node.artifact.href : undefined);
  const coverShown = useCoverShown(path ?? []);
  if (!isCard(node) || !path || target.nodes.length !== 1) return null;
  const { href, live } = node.artifact;
  const id = target.slide.id;
  const host = cardHost();
  const link = cardDestination(node.artifact, host, info);
  // A card inside another element or in the slide's flow can still be shown as a card again.
  const offers = selected?.offers;
  const enabled = !targetLocked(target) && host?.editable;
  return (
    <Section title={uiText('Linked artifact')}>
      <Note>{info?.title ?? href}</Note>
      {link && (
        <Button size="sm" variant="ghost" icon={<ArrowUpRight className="size-3.5" />} onClick={() => window.open(link.href, '_blank', 'noopener,noreferrer')}>
          {uiText('Open artifact')}
        </Button>
      )}
      {enabled && offers?.slide && <Button size="sm" variant="ghost" onClick={() => makeCardSlide(id, path)}>{CARD_WORDS.slide}</Button>}
      {host?.editable && offers?.cover && (
        <Button size="sm" variant="ghost" aria-pressed={coverShown} title={CARD_WORDS.coverTip} onClick={() => toggleCover(id, path)}>{CARD_WORDS.editCover}</Button>
      )}
      {enabled && (live || offers?.display) && (
        <Button size="sm" variant="ghost" onClick={() => switchCardDisplay(id, path, node)}>
          {!live ? CARD_WORDS.page : offers?.ownCover ? CARD_WORDS.cover : CARD_WORDS.card}
        </Button>
      )}
      {enabled && offers?.edits && (
        <Row label={CARD_WORDS.edits} tip={CARD_WORDS.editing[cardEditing(live === 'edit', info?.type)]}>
          <SwitchInput aria-label={CARD_WORDS.edits} checked={live === 'edit'}
            onChange={on => displayCard(id, path, node, on ? 'edit' : 'read')} />
        </Row>
      )}
      {live && !(offers && link?.frame && previewAllowed(target.slide)) && <Note>{uiText('This preview is unavailable. The link stays on the slide.')}</Note>}
    </Section>
  );
}
