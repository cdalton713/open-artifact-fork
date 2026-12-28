/**
 * A template's card in Templates' grid, and the parts of it other places draw too: its picture (its first preview
 * through the daemon, else the look of the type it is built on), its name (marked Official for the official
 * marketplace's entries only), what to give it and what it gives, and, along its foot, the types it makes in their own
 * colors, its license when that is not MIT (most templates'), where a third party's comes from, how it stands here
 * (installed, an update waiting) and how often it was installed.
 *
 * Its picture goes through the example's pages as the pointer moves across it, from the first at its left to the last at
 * its right, with a mark for each along its foot. At its corner, once the pointer or the keyboard is on the card: Copy
 * prompt, the shortest way to use it from any agent (template-prompt.ts), and Quick look, its pages large
 * (QuickLook.tsx).
 *
 * But for those two, the whole card is one button: it starts the template (its form, whose own link shows the details),
 * or shows the details where a click cannot start it (`cardStarts`, logic.ts). Everything a publisher wrote is text.
 */
import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { CopyPrompt } from '../components/PromptBox.tsx';
import { isKey, type Translate } from '../i18n.ts';
import { readPromptLanguage } from '../languages.ts';
import { Icon, ICON, isKnownType, TypeIcon, typeStyle } from '../look.tsx';
import { usePage } from '../store.ts';
import { GalleryImage, useLoadedPictures } from './GalleryImage.tsx';
import { installsText, installsTitle } from '../statistics-view.ts';
import { cardVersion, licenseView, pageUnder, type GalleryCard, type LicenseView, type TemplateCardView } from './logic.ts';
import { agentCanUse, cardPromptUrl, templatePrompt } from './template-prompt.ts';

/** How many templates, in the page's words ("1 template", "3 templates"). */
export const templatesText = (t: Translate, count: number): string => (count === 1 ? t('gallery.templatesOne') : t('gallery.templatesMany', { count: String(count) }));

/** How many files, in the page's words ("1 file", "12 files"). */
export const filesText = (t: Translate, count: number): string => (count === 1 ? t('template.filesOne') : t('template.filesMany', { count: String(count) }));

/** A built-in type's name in the page's words. */
export const builtinName = (t: Translate, id: string): string => {
  const key = `type.${id}`;
  return isKey(key) ? t(key) : id;
};

/** How a card stands here, in words: installed under another id says which. */
export function standingText(card: Pick<GalleryCard, 'standing' | 'local' | 'id'>, t: Translate): string {
  if (card.standing === 'installed' && card.local && card.local.id !== card.id) return t('gallery.installedAs', { id: card.local.id });
  return t(`gallery.standing.${card.standing}` as const);
}

/** A card's picture: its first preview, else the look of the type it is built on, else a generic one. */
export function CardArt({ card, size = 34 }: { card: Pick<GalleryCard, 'base' | 'images'>; size?: number }) {
  const base = card.base?.[0];
  const art =
    base && isKnownType(base) ? (
      <span className="oa-gcard-art" style={typeStyle(base)}>
        <TypeIcon type={base} size={size} />
      </span>
    ) : (
      <span className="oa-gcard-art">
        <Icon d={ICON.types} size={Math.round(size * 0.88)} />
      </span>
    );
  return card.images[0] ? <GalleryImage route={card.images[0]} alt="" className="oa-gcard-img" fallback={art} /> : art;
}

/** The Official mark, beside the name of an entry of the official marketplace. */
export function OfficialMark({ t }: { t: Translate }) {
  return (
    <span className="oa-gofficial" data-testid="template-official">
      <Icon d={ICON.tick} size={11} />
      {t('gallery.official')}
    </span>
  );
}

/** How often an official template was installed ("1,234 installs"); nothing when that is not known, or never. */
export function InstallCount({ installs, t }: { installs: number | null | undefined; t: Translate }) {
  const text = installsText(installs, t);
  if (!text) return null;
  return (
    <span className="oa-ginstalls" data-testid="template-installs" data-installs={installs ?? undefined} title={installsTitle(installs, t)}>
      {text}
    </span>
  );
}

/** "Based on Slides", or "Own page" for a type with a page of its own. */
export const basedOnText = (base: readonly string[] | null, t: Translate): string =>
  base?.length ? t('template.basedOn', { base: base.map((id) => builtinName(t, id)).join(', ') }) : t('gallery.ownPage');

/** A built-in type's name where there is room for a word: without what its name explains in parentheses ("Page (free HTML pages)"). */
const chipName = (t: Translate, id: string): string => builtinName(t, id).replace(/\s*[(（][^)）]*[)）]$/, '');

/**
 * The types a template makes, each its icon and name in the type's own colors, as on the home page's tiles: "Based on
 * Slides" to a screen reader. A type with a page of its own says so.
 */
export function TypeChips({ base, t, testId }: { base: readonly string[] | null; t: Translate; testId?: string }) {
  const words = basedOnText(base, t);
  return (
    <span className="oa-gtypes" role="img" aria-label={words} title={words} data-testid={testId}>
      {base?.length ? (
        base.map((id) => (
          <span key={id} className="oa-gtype" data-type={id} style={typeStyle(id)}>
            <TypeIcon type={id} size={12} />
            {chipName(t, id)}
          </span>
        ))
      ) : (
        <span className="oa-gtype" data-type="own" style={typeStyle('')}>
          <Icon d={ICON.types} size={12} />
          {t('gallery.ownPage')}
        </span>
      )}
    </span>
  );
}

/** A license in words: its name, and that it is not settled when its publisher says so. */
export const licenseText = (license: LicenseView, t: Translate): string =>
  !license.pending ? license.name : license.name ? t('gallery.licensePending', { name: license.name }) : t('gallery.licensePendingShort');

/** A license where there is only room for a few words: its name, or that it is not settled, with what to do on hover. */
export function LicenseMark({ license, t }: { license: LicenseView; t: Translate }) {
  return (
    <span className="oa-glicense" data-testid="template-license" data-pending={license.pending || undefined} title={license.pending ? `${licenseText(license, t)}. ${t('gallery.licenseAsk')}` : `${t('gallery.fact.license')}: ${license.name}`}>
      {license.pending ? t('gallery.licensePendingShort') : license.name}
    </span>
  );
}

/** A card's version in words: the one on this computer when it is here, with the newer one there is ({@link cardVersion}). */
export function versionText(card: GalleryCard, t: Translate): string {
  const { version, newer } = cardVersion(card);
  return version && newer ? t('gallery.versionNewer', { version, newer }) : (version ?? '');
}

/**
 * Under a template's name where it is about to be used: Official (`marked`: unless its name's own bar says so), the
 * types it makes, its version, license and installs. With `onUpdate`, a newer version is a link that brings it.
 */
export function TemplateTags({ card, base, marked = true, onUpdate, updating = false, t }: {
  card: GalleryCard | null;
  base: readonly string[] | null;
  marked?: boolean;
  onUpdate?: () => void;
  updating?: boolean;
  t: Translate;
}) {
  const license = licenseView(card?.entry?.license);
  const official = marked && card?.source.kind === 'marketplace' && card.source.official;
  const { version: here, newer } = card ? cardVersion(card) : { version: null, newer: null };
  const linked = !!newer && !!onUpdate;
  const version = card && (linked ? here : versionText(card, t));
  if (!official && !base?.length && !version) return null;
  return (
    <div className="oa-gtags" data-testid="template-tags">
      {(official || !!base?.length) && (
        <span className="oa-gtags-row">
          {official && <OfficialMark t={t} />}
          {!!base?.length && <TypeChips base={base} t={t} />}
        </span>
      )}
      <span className="oa-gtags-more">
        {version && <span data-testid="template-version">{version}</span>}
        {linked && (
          <span>
            <button type="button" className="oa-link" data-testid="template-update" aria-busy={updating || undefined} disabled={updating} onClick={onUpdate}>
              {updating ? t('gallery.updating') : t('gallery.updateTo', { version: newer })}
            </button>
          </span>
        )}
        {license && <LicenseMark license={license} t={t} />}
        <InstallCount installs={card?.installs} t={t} />
      </span>
    </div>
  );
}

/**
 * Copies the prompt that has the person's agent use this template (template-prompt.ts), in the language they picked last:
 * nothing to fill in, they say what to make after pasting it. Nothing for one no agent could use by its address.
 */
export function CopyTemplate({ card, t, className }: { card: GalleryCard; t: Translate; className?: string }) {
  const copyPrompt = usePage((s) => s.copyPrompt);
  const url = cardPromptUrl(card);
  if (!url) return null;
  return (
    <CopyPrompt
      text={url}
      label={t('start.copy')}
      named={t('template.copyNamed', { name: card.name })}
      className={className}
      testId="template-copy"
      t={t}
      // Written at the click: the language may have been picked since this was drawn.
      onCopy={() => copyPrompt(templatePrompt(t, card.name, url, readPromptLanguage()), agentCanUse(card))}
    />
  );
}

/** The words of how a card stands, when it says so ({@link TemplateCardView.state}). */
function stateText(card: GalleryCard, view: TemplateCardView, t: Translate): string {
  if (view.state === null) return '';
  if (view.state === 'blocked') return t('gallery.blocked');
  if (view.state === 'update') return t('gallery.standing.update');
  return standingText(card, t);
}

/** How long the pointer stays on a card before its pages load. */
const PAGES_WAIT_MS = 90;

/** The page of a card's example under the pointer, as loaded so far: null while the pointer is elsewhere. */
function usePageUnder(pages: readonly string[]) {
  const [at, setAt] = useState<number | null>(null);
  // A pointer on its way across the cards loads nothing: its pages load once it stays on one.
  const [stayed, setStayed] = useState(false);
  const over = at !== null;
  useEffect(() => {
    if (!over) return setStayed(false);
    const timer = setTimeout(() => setStayed(true), PAGES_WAIT_MS);
    return () => clearTimeout(timer);
  }, [over]);
  const loaded = useLoadedPictures(pages, stayed);
  const last = useRef<string | null>(null);
  if (at === null) last.current = null;
  // A page still loading leaves the one before it (or the card's own picture) where it is.
  else last.current = loaded.get(pages[at] ?? '') ?? last.current;
  return { at, src: last.current, setAt };
}

/** What is over a picture whose pages turn: the page under the pointer, and a mark for each of them. */
function PageTurned({ turning, pages }: { turning: ReturnType<typeof usePageUnder>; pages: readonly string[] }) {
  if (turning.at === null) return null;
  return (
    <>
      {turning.src && <img className="oa-gcard-page" src={turning.src} alt="" draggable={false} referrerPolicy="no-referrer" />}
      <span className="oa-gcard-marks" aria-hidden="true">
        {pages.map((route, i) => (
          <span key={route} data-on={i === turning.at ? 'true' : undefined} />
        ))}
      </span>
    </>
  );
}

/** A template's picture outside its card (the start form's), its pages turning under the pointer as the card's do. */
export function TemplateCover({ card, size }: { card: GalleryCard; size?: number }) {
  const turning = usePageUnder(card.pages);
  const onPointer = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || card.pages.length < 2) return;
    const box = event.currentTarget.getBoundingClientRect();
    turning.setAt(pageUnder(event.clientX - box.left, box.width, card.pages.length));
  };
  return (
    <span className="oa-gcover" data-testid="template-cover" data-page={turning.at ?? undefined} onPointerEnter={onPointer} onPointerMove={onPointer} onPointerLeave={() => turning.setAt(null)}>
      <CardArt card={card} size={size} />
      <PageTurned turning={turning} pages={card.pages} />
    </span>
  );
}

export function TemplateCard({ card, view, takes, gives, starts, t, onPick, onLook }: {
  card: GalleryCard;
  view: TemplateCardView;
  /** What to give it (`startTakes`); '' when it asks for nothing to be written or added. */
  takes: string;
  /** What it gives: the sentence its form says too. */
  gives: string;
  /** Clicking it starts it (`cardStarts`); else it shows its details. */
  starts: boolean;
  t: Translate;
  onPick(): void;
  /** Quick look; absent for one without a picture. */
  onLook?: () => void;
}) {
  const id = useId();
  const picture = useRef<HTMLSpanElement>(null);
  const turning = usePageUnder(card.pages);
  // A finger goes over the cards to scroll: only a mouse or a pen turns the pages. Over its two buttons they stay.
  const onPointer = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || card.pages.length < 2 || (event.target as Element).closest?.('.oa-gcard-acts')) return;
    const box = picture.current?.getBoundingClientRect();
    if (!box) return;
    turning.setAt(event.clientY < box.bottom ? pageUnder(event.clientX - box.left, box.width, card.pages.length) : null);
  };
  const state = stateText(card, view, t);
  const license = licenseView(card.entry?.license);
  return (
    <li
      className="oa-gcard"
      data-gallery-card={card.key}
      data-standing={card.standing}
      data-testid="template-card"
      data-page={turning.at ?? undefined}
      onPointerEnter={onPointer}
      onPointerMove={onPointer}
      onPointerLeave={() => turning.setAt(null)}
    >
      <button
        type="button"
        className="oa-gcard-open"
        data-testid={starts ? 'template-use' : 'template-open'}
        aria-label={starts ? t('template.useNamed', { name: card.name }) : undefined}
        aria-describedby={`${id}-about`}
        onClick={onPick}
      >
        <span ref={picture} className="oa-gcard-pic">
          <CardArt card={card} />
          <PageTurned turning={turning} pages={card.pages} />
        </span>
        <span className="oa-gcard-body">
          <span className="oa-gcard-title">
            <span className="oa-gcard-name" dir="auto">
              {card.name}
            </span>
            {view.official && <OfficialMark t={t} />}
          </span>
          <span id={`${id}-about`} className="oa-gcard-about">
            {takes ? (
              <span className="oa-gcard-facts">
                <span className="oa-gcard-fact">{t('start.takes')}</span>
                <span className="oa-gcard-takes" data-testid="template-card-takes" dir="auto">
                  {takes}
                </span>
                {gives && (
                  <>
                    <span className="oa-gcard-fact">{t('start.gives')}</span>
                    <span className="oa-gcard-line" dir="auto">
                      {gives}
                    </span>
                  </>
                )}
              </span>
            ) : (
              <span className="oa-gcard-line" dir="auto">
                {gives}
              </span>
            )}
            <span className="oa-gcard-foot">
              <TypeChips base={view.base} t={t} />
              {license && (license.pending || license.name !== 'MIT') && <LicenseMark license={license} t={t} />}
              {view.from && (
                <span className="oa-gcard-from" data-testid="template-card-from" dir="auto">
                  {view.from}
                </span>
              )}
              {state && (
                <span className="oa-gcard-state" data-testid="gallery-card-standing" data-state={view.state ?? undefined}>
                  {state}
                </span>
              )}
              <InstallCount installs={card.installs} t={t} />
            </span>
          </span>
        </span>
      </button>
      <span className="oa-gcard-acts">
        <CopyTemplate card={card} t={t} className="oa-gcard-act" />
        {onLook && (
          <button type="button" className="oa-gcard-act" data-testid="template-look" aria-label={t('gallery.lookNamed', { name: card.name })} title={t('gallery.look')} onClick={onLook}>
            <Icon d={ICON.look} size={14} />
            <span className="oa-btn-text">{t('gallery.look')}</span>
          </button>
        )}
      </span>
    </li>
  );
}
