/**
 * What a template's details say of it in short (GalleryDetail.tsx), beside its description: {@link DetailFacts}, a table
 * of its category, version, license, the design it was adapted from, who made it and where it comes from;
 * {@link DetailStarts}, what it can start from, with the type each makes when they differ; and {@link DetailAsks}, what its start form
 * asks for, one by one: which kind of answer, what is required, the choices and the one it starts with.
 *
 * Everything a publisher wrote is text. Their addresses are links only when they are `https:`, and each says the site it
 * goes to (`webLink`, logic.ts), never words of the publisher's own.
 */
import type { ReactNode } from 'react';
import type { Translate } from '../i18n.ts';
import { Icon, ICON } from '../look.tsx';
import { categoryName, creditView, licenseView, webLink, type Asked, type GalleryCard, type WebLink } from './logic.ts';
import { licenseText, TypeChips } from './TemplateCard.tsx';

/** A link out of the page: its words, else the site it goes to. */
function Out({ link, children, testId }: { link: WebLink; children?: ReactNode; testId?: string }) {
  return (
    <a className="oa-set-ext" href={link.href} target="_blank" rel="noopener noreferrer" title={link.href} data-testid={testId}>
      {children ?? link.host}
      <Icon d={ICON.external} size={11} />
    </a>
  );
}

export function DetailFacts({ card, version, source, sourceTitle, t }: {
  card: GalleryCard;
  /** Its version: the one on this computer when it is here, with the newer one there is (`versionText`). */
  version: string | null;
  /** Where it comes from, and the whole of it on hover. */
  source: string;
  sourceTitle?: string;
  t: Translate;
}) {
  const credit = creditView(card);
  const license = licenseView(card.entry?.license);
  const homepage = webLink(card.entry?.homepage);
  const rows: Array<[key: string, name: string, value: ReactNode]> = [];
  // One with no category, or one the page does not know, is filed under Other: that says nothing of it.
  if (card.category !== 'other') rows.push(['category', t('gallery.fact.category'), <span data-testid="gallery-detail-category">{categoryName(card.category, t('time.locale'))}</span>]);
  if (version) rows.push(['version', t('gallery.fact.version'), <span data-testid="gallery-detail-version">{version}</span>]);
  if (license) {
    rows.push([
      'license',
      t('gallery.fact.license'),
      <>
        <span data-testid="gallery-detail-license" data-pending={license.pending || undefined}>
          {license.link ? <Out link={license.link}>{license.name}</Out> : licenseText(license, t)}
        </span>
        {license.pending && (
          <small className="oa-gfacts-note" data-testid="gallery-detail-license-note">
            {t('gallery.licenseAsk')}
          </small>
        )}
      </>,
    ]);
  }
  if (credit?.original) rows.push(['original', t('gallery.fact.original'), <Out link={credit.original} testId="gallery-detail-original" />]);
  if (credit) {
    rows.push([
      'author',
      t('gallery.fact.author'),
      <span data-testid="gallery-detail-publisher" dir="auto">
        {credit.link ? <Out link={credit.link}>{credit.author}</Out> : credit.author}
        {credit.adaptedBy && <span className="oa-gfacts-more"> · {t('gallery.adaptedBy', { name: credit.adaptedBy })}</span>}
      </span>,
    ]);
  }
  rows.push([
    'from',
    t('gallery.fact.from'),
    <span data-testid="gallery-detail-source" title={sourceTitle} dir="auto">
      {source}
    </span>,
  ]);
  if (homepage) rows.push(['homepage', t('gallery.fact.homepage'), <Out link={homepage} testId="gallery-detail-homepage" />]);
  return (
    <dl className="oa-gfacts" data-testid="gallery-detail-facts" aria-label={t('gallery.facts')}>
      {rows.map(([key, name, value]) => (
        <div key={key} data-fact={key}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DetailStarts({ starts, t }: { starts: ReadonlyArray<{ id: string; name: string; base: string | null }>; t: Translate }) {
  if (!starts.length) return null;
  return (
    <section className="oa-gdetail-part">
      <h3>{t('template.starts')}</h3>
      <ul className="oa-grows" data-testid="template-detail-starts">
        {starts.map((start) => (
          <li key={start.id} data-start={start.id}>
            <span dir="auto">{start.name}</span>
            {start.base && <TypeChips base={[start.base]} t={t} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What kind of answer a question takes, in words. */
function kindText(input: Asked, t: Translate): string {
  if (input.type === 'boolean') return t(input.on ? 'template.kind.on' : 'template.kind.off');
  return t(input.type === 'longtext' ? 'template.kind.text' : (`template.kind.${input.type}` as const));
}

export function DetailAsks({ asked, t }: { asked: readonly Asked[]; t: Translate }) {
  if (!asked.length) return null;
  return (
    <section className="oa-gdetail-part">
      <h3>{t('template.asks')}</h3>
      <ul className="oa-grows oa-gasks" data-testid="template-detail-inputs">
        {asked.map((input) => {
          // A sentence of help says more than an example; a list of choices says it all.
          const about = input.help ?? (input.options.length ? null : input.example);
          return (
            <li key={input.id} data-input={input.id} data-required={input.required ? 'true' : undefined}>
              <span className="oa-gask-head">
                <b dir="auto">{input.label}</b>
                {input.required && <span className="oa-gask-required">{t('template.markRequired')}</span>}
                <span className="oa-gask-kind">{kindText(input, t)}</span>
              </span>
              {about && (
                <span className="oa-gask-about" dir="auto">
                  {about}
                </span>
              )}
              {input.options.length > 0 && (
                <span className="oa-gask-options">
                  {input.options.map((option) => (
                    <span key={option.label} data-chosen={option.chosen ? 'true' : undefined} dir="auto">
                      {option.label}
                      {option.chosen && <small> {t('template.markDefault')}</small>}
                    </span>
                  ))}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
