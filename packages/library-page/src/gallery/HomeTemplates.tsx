/**
 * The home page's Templates shelf, between the new tiles and the artifacts: one row on a tinted band of its own, first
 * the templates on this computer (installed ones and the person's own types, the ones used last first), then the
 * official marketplace's templates not installed yet (`templateShelf`). Each is a small card: its picture, its name,
 * its line, how it stands (with Official for the official marketplace's entries, and how often one was installed),
 * and Use. The card and Use both start it (installing an official one first, in the same dialog); where a click on the
 * card cannot (`cardStarts`, logic.ts), it shows the details in Templates instead.
 *
 *   Templates  4 installed · 6 more official              [‹] [›]  Browse all templates →
 *   [▣ Podcast digest  Use] [▣ Translate  Use] [▣ Book cards  Use] [▣ Tech talk deck  Use] │ [▣ …
 *
 * The row never wraps: what does not fit scrolls sideways (a trackpad, the keyboard's focus, or ‹ and ›, shown only
 * then, a row's width at a time), its edges fading where there is more; it ends with Browse all templates. Shown with
 * something on it; otherwise the new tiles keep their Browse templates… tile.
 *
 * It reads the marketplaces, then the official one's entries as last read (the daemon reads it from GitHub the first
 * time); a list that is old by then (`marketStale`) is fetched again while its cards are on screen, also on coming back
 * to a page left open. A read that listed nothing is not tried again until the page is shown again; one that worked is
 * read again (no fetch) when the library's types change or a template dialog installs something, so the cards say how
 * they stand. The installed templates show at once, before that read.
 *
 * On a narrow page (a side panel) the same templates are a list of rows instead (`HomeTemplateRows`): a picture, the
 * name with Official, its line, and Use.
 */
import type { GalleryEntry, MarketplaceView } from '@openartifactsai/protocol';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { SettingsApi } from '../api.ts';
import { usePageEnv } from '../env.tsx';
import type { Translate } from '../i18n.ts';
import { Icon, ICON, isKnownType, tileLook, TypeIcon, typeStyle } from '../look.tsx';
import { installsText } from '../statistics-view.ts';
import { needsStartForm } from '../start-form.ts';
import { usePage } from '../store.ts';
import { GalleryImage } from './GalleryImage.tsx';
import { cardStarts, entriesAnswerOf, marketplacesOf, marketStale, officialCards, rowColumns, type GalleryCard, type ShelfItem } from './logic.ts';
import { basedOnText, InstallCount, OfficialMark } from './TemplateCard.tsx';

/** The official marketplace's cards for the home page; null while unread, and when there are none to show. */
export function useOfficialTemplates(api: SettingsApi | undefined, enabled: boolean, lang: string): { cards: GalleryCard[] | null; title: string | null } {
  const types = usePage((s) => s.types);
  const templateChanges = usePage((s) => s.templateChanges);
  const typesKey = useMemo(() => types.map((tile) => tile.id).join(' '), [types]);
  const [read, setRead] = useState<{ markets: MarketplaceView[]; marketplace: MarketplaceView | null; entries: GalleryEntry[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const run = useRef(0);
  /** How often the page was come back to: a tab, or Desktop's window, left open looks at how old the list is again. */
  const [returns, setReturns] = useState(0);
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && setReturns((n) => n + 1);
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, []);

  // Away from the home page (Templates, Settings, a folder): a read that failed is tried again on coming back.
  useEffect(() => {
    if (!enabled) setFailed(false);
  }, [enabled]);

  useEffect(() => {
    if (!api || !enabled || failed) return;
    const now = ++run.current;
    const fail = () => now === run.current && (setFailed(true), setRead(null));
    void (async () => {
      try {
        const markets = marketplacesOf(await api.call<unknown>('marketplaces'));
        const official = markets.find((m) => m.official);
        if (!official) return now === run.current && setRead({ markets, marketplace: null, entries: [] });
        const ask = async (fetched: boolean) => entriesAnswerOf(await api.call<unknown>('marketplaces.entries', { query: { name: official.name, ...(fetched ? { refresh: '1' } : {}) } }));
        const show = (answer: Awaited<ReturnType<typeof ask>>) => setRead({ markets, marketplace: answer.marketplace, entries: answer.entries });
        const answer = await ask(false);
        if (now !== run.current) return;
        // With nothing read before, a read that failed is not tried again while the page stays: each try would ask
        // GitHub again. What was read before is shown, whatever the last read said.
        if (answer.marketplace?.error && !answer.entries.length) return fail();
        show(answer);
        if (!answer.marketplace || !marketStale(answer.marketplace)) return;
        // Old: these cards stay until the ones there are now have come, or for good when they cannot be read.
        const fresh = await ask(true).catch(() => null);
        if (now === run.current && fresh?.entries.length) show(fresh);
      } catch {
        fail();
      }
    })();
  }, [api, enabled, failed, typesKey, templateChanges, returns]);

  const cards = useMemo(() => (enabled && read ? officialCards(read.markets, read, lang) : null), [enabled, read, lang]);
  return { cards, title: read?.marketplace?.title ?? null };
}

/** What a shelf item's card and row do at a click, and its Use. */
function useShelfActs(title: string | null, canCreate: boolean) {
  const openGallery = usePage((s) => s.openGallery);
  const startTemplate = usePage((s) => s.startTemplate);
  const begin = usePage((s) => s.begin);
  // An official one (installed or not) goes the way its card goes; a type of this computer's starts as its tile did.
  const use = (item: ShelfItem) => (item.card ? startTemplate(item.card, { marketTitle: title }) : item.tile && begin(item.tile.id));
  const starts = (item: ShelfItem) => (item.card ? cardStarts(item.card, item.tile ?? undefined, canCreate) : canCreate && !!item.tile && needsStartForm(item.tile));
  return { use, open: (item: ShelfItem) => (starts(item) ? use(item) : openGallery(item.key)) };
}

/** The built-in type a shelf item is drawn as: the first it is built on, else its tile's look. */
const lookOf = (item: ShelfItem): string | undefined => item.base?.find(isKnownType) ?? (item.tile ? tileLook(item.tile) : undefined);

/** A shelf item's picture: the installed type's own icon, else its entry's icon, else the look of the type it is built on. */
export function ShelfPic({ item, size }: { item: ShelfItem; size: number }) {
  const { api } = usePageEnv();
  const [failed, setFailed] = useState(false);
  const look = lookOf(item);
  const known = look !== undefined && isKnownType(look);
  const art = (
    <span className="oa-shelf-art" style={known ? typeStyle(look) : undefined}>
      {known ? <TypeIcon type={look} size={size} /> : <Icon d={ICON.types} size={Math.round(size * 0.88)} />}
    </span>
  );
  const src = item.tile?.icon && api.typeIconUrl ? api.typeIconUrl(item.tile.id) : null;
  useEffect(() => setFailed(false), [src]);
  if (src && !failed) return <img className="oa-shelf-img" src={src} alt="" draggable={false} onError={() => setFailed(true)} />;
  const icon = item.card?.entry?.icon;
  if (icon) return <GalleryImage route={icon} alt="" className="oa-shelf-img" fallback={art} />;
  return art;
}

/** How an item stands, in words: installed, an update waiting; else what it is built on. */
function standing(item: ShelfItem, t: Translate): string {
  if (item.state === 'update') return t('gallery.standing.update');
  if (item.state === 'installed') return t('gallery.standing.installed');
  return basedOnText(item.base, t);
}

/** One card of the shelf. */
function ShelfCard({ item, t, canUse, after, onOpen, onUse }: { item: ShelfItem; t: Translate; canUse: boolean; after: boolean; onOpen(): void; onUse(): void }) {
  // The line has room for one of the two: how often it is installed says more here than what it is built on.
  const counted = installsText(item.card?.installs, t) !== '';
  return (
    <li
      className="oa-shelf-card"
      data-testid="template-card"
      data-gallery-card={item.key}
      data-shelf={item.installed ? 'installed' : 'official'}
      {...(item.card ? { 'data-standing': item.card.standing } : {})}
      {...(after ? { 'data-after': 'true' } : {})}
      {...(canUse ? { 'data-use': 'true' } : {})}
    >
      <button type="button" className="oa-shelf-open" title={item.summary || undefined} onClick={onOpen}>
        <span className="oa-shelf-pic">
          <ShelfPic item={item} size={22} />
        </span>
        <span className="oa-shelf-text">
          <span className="oa-shelf-name">
            <span className="oa-gcard-name" dir="auto">
              {item.name}
            </span>
          </span>
          <span className="oa-shelf-line" dir="auto">
            {item.summary}
          </span>
          {/* Official beside how it stands, not beside the name: the name keeps the card's width. The line runs on under
              Use; a count that still does not fit is left out whole, not cut. */}
          <span className="oa-shelf-meta" {...(counted ? { 'data-counted': 'true' } : {})}>
            {item.official && <OfficialMark t={t} />}
            {(item.state || !counted) && (
              <span className="oa-shelf-state" data-testid="gallery-card-standing" data-state={item.state ?? 'none'}>
                {item.state === 'installed' && <Icon d={ICON.tick} size={11} />}
                <span className="oa-shelf-state-text">{standing(item, t)}</span>
              </span>
            )}
            <InstallCount installs={item.card?.installs} t={t} />
          </span>
        </span>
      </button>
      {canUse && (
        <button type="button" className="oa-shelf-use" data-testid="template-use" aria-label={t('template.useNamed', { name: item.name })} onClick={onUse}>
          {t('template.use')}
        </button>
      )}
    </li>
  );
}

/** Where the row is scrolled: more before it, more after it. */
interface Edges {
  start: boolean;
  end: boolean;
}

/** The gap between the shelf's cards, as `.oa-shelf-row` has it. */
const SHELF_GAP = 12;

/** The shelf. */
export function HomeTemplates({ installed, official, title, t, canCreate }: { installed: ShelfItem[]; official: ShelfItem[]; title: string | null; t: Translate; canCreate: boolean }) {
  const openGallery = usePage((s) => s.openGallery);
  const acts = useShelfActs(title, canCreate);
  const scroller = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(4);
  const [edges, setEdges] = useState<Edges>({ start: false, end: false });

  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    // As many cards as a row fits (each at least 240px wide), and whether there is more on either side.
    const measure = () => {
      setColumns(rowColumns(box.clientWidth, 240, SHELF_GAP));
      const start = box.scrollLeft > 1;
      const end = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
      setEdges((was) => (was.start === start && was.end === end ? was : { start, end }));
    };
    measure();
    box.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(box);
    if (box.firstElementChild) observer?.observe(box.firstElementChild);
    return () => {
      box.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, []);

  /** A row's width back (-1) or on (1). */
  const page = (way: -1 | 1) => {
    const box = scroller.current;
    if (!box) return;
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    // A row's width and a gap: the next row's first card where the first was.
    box.scrollBy({ left: way * (box.clientWidth + SHELF_GAP), behavior: still ? 'auto' : 'smooth' });
  };

  const count = [
    installed.length > 0 ? t('home.templatesInstalled', { count: String(installed.length) }) : '',
    official.length > 0 ? t(installed.length > 0 ? 'home.templatesMore' : 'home.templatesOfficial', { count: String(official.length) }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const scrolls = edges.start || edges.end;

  return (
    <section className="oa-shelf" data-testid="home-templates" aria-labelledby="oa-home-templates-title">
      <div className="oa-shelf-head">
        <h2 id="oa-home-templates-title">{t('home.templates')}</h2>
        <span className="oa-shelf-count" data-testid="home-templates-count">
          {count}
        </span>
        <div className="oa-shelf-nav">
          {scrolls && (
            <>
              <button type="button" className="oa-shelf-arrow" data-testid="home-templates-back" aria-label={t('home.templatesBack')} title={t('home.templatesBack')} disabled={!edges.start} onClick={() => page(-1)}>
                <Icon d={ICON.chevronBack} size={16} />
              </button>
              <button type="button" className="oa-shelf-arrow" data-testid="home-templates-on" aria-label={t('home.templatesOn')} title={t('home.templatesOn')} disabled={!edges.end} onClick={() => page(1)}>
                <Icon d={ICON.chevron} size={16} />
              </button>
            </>
          )}
          <button type="button" className="oa-glink" data-testid="home-templates-all" onClick={() => openGallery()}>
            {t('home.templatesAll')}
          </button>
        </div>
      </div>
      <div ref={scroller} className="oa-shelf-scroll" data-more-start={edges.start} data-more-end={edges.end}>
        <ul className="oa-shelf-row" style={{ '--oa-shelf-cols': columns } as CSSProperties}>
          {installed.map((item) => (
            <ShelfCard key={item.key} item={item} t={t} canUse={canCreate} after={false} onOpen={() => acts.open(item)} onUse={() => acts.use(item)} />
          ))}
          {official.map((item, at) => (
            <ShelfCard key={item.key} item={item} t={t} canUse={canCreate} after={at === 0 && installed.length > 0} onOpen={() => acts.open(item)} onUse={() => acts.use(item)} />
          ))}
          <li className="oa-shelf-end">
            <button type="button" data-testid="home-templates-end" onClick={() => openGallery()}>
              <Icon d={ICON.types} size={16} />
              {t('home.templatesEnd')}
            </button>
          </li>
        </ul>
      </div>
    </section>
  );
}

/** How many templates the narrow home lists. */
export const HOME_ROWS = 4;

/** The shelf on a narrow page: "Templates", All templates ›, and a row for each of the first ones. */
export function HomeTemplateRows({ items, title, t, canCreate }: { items: ShelfItem[]; title: string | null; t: Translate; canCreate: boolean }) {
  const openGallery = usePage((s) => s.openGallery);
  const acts = useShelfActs(title, canCreate);
  return (
    <section className="oa-nsection" data-testid="narrow-templates" aria-labelledby="oa-narrow-templates-title">
      <div className="oa-nsection-head">
        <h2 id="oa-narrow-templates-title" className="oa-nsection-title">
          {t('home.templatesShort')}
        </h2>
        <button type="button" className="oa-nlink" data-testid="narrow-templates-all" onClick={() => openGallery()}>
          {t('home.templatesAllShort')}
        </button>
      </div>
      <ul className="oa-ntemplates">
        {items.slice(0, HOME_ROWS).map((item) => (
          <li key={item.key} className="oa-ntemplate" data-testid="narrow-template" data-gallery-card={item.key} data-shelf={item.installed ? 'installed' : 'official'} {...(item.card ? { 'data-standing': item.card.standing } : {})}>
            <button type="button" className="oa-ntemplate-open" onClick={() => acts.open(item)}>
              <span className="oa-ntemplate-pic">
                <ShelfPic item={item} size={20} />
              </span>
              <span className="oa-ntemplate-text">
                <span className="oa-ntemplate-name">
                  <span dir="auto">{item.name}</span>
                  {item.official && <OfficialMark t={t} />}
                </span>
                <span className="oa-ntemplate-sub">
                  <span className="oa-ntemplate-line" dir="auto">
                    {item.summary}
                  </span>
                  <InstallCount installs={item.card?.installs} t={t} />
                </span>
              </span>
            </button>
            {canCreate && (
              <button type="button" className="oa-ntemplate-use" data-testid="template-use" aria-label={t('template.useNamed', { name: item.name })} onClick={() => acts.use(item)}>
                {t('template.use')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
