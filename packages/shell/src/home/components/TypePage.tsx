/**
 * A type's page on a site (`/t/<id>`, `homeBoot.typePage`), in the library page's look: the site's name as the title,
 * which leads home, then the type: who published it, what its page may use and reach (the words `types install` and the
 * Install dialog use), how to install it on a computer, its package, its SKILL.md as plain text, and for its publisher
 * or a site admin who sees it and Unpublish. Read-only otherwise: a type is published from a computer
 * (`open-artifacts types publish`). Everything the publisher wrote is drawn as text.
 */

import {
  Dialog,
  SettingsButton,
  SettingsGroup,
  SettingsNote,
  SettingsRow,
  SettingsSegmented,
} from '@openartifactsai/library-page';
import type { SiteTypeDetail, SiteTypeVisibility } from '@openartifactsai/protocol';
import { ArrowLeft, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ago } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { createSiteTypesApi } from '../../lib/site-types.ts';
import { Account } from '../../components/Account.tsx';
import { homeBoot } from '../host.ts';
import { SignIn, SiteLinks, siteName, useTheme } from './SiteHome.tsx';
import { publisherName, VISIBILITY_LABEL } from './SiteSettings.tsx';

const siteTypes = createSiteTypesApi();

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** How the last change went, said under the type's Manage group. */
type Said = { tone: 'success' | 'danger'; text: string } | null;

/** For its publisher or a site admin: who sees it, and Unpublish (asked first). */
function Manage({ type, onChange }: { type: SiteTypeDetail; onChange: (next: SiteTypeDetail | null, said: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const change = async (visibility: SiteTypeVisibility): Promise<void> => {
    setBusy(true);
    setSaid(null);
    try {
      onChange(await siteTypes.setVisibility(type.id, visibility), '');
    } catch (error) {
      setSaid({ tone: 'danger', text: t('siteTypeCouldNot', { error: errorText(error) }) });
    } finally {
      setBusy(false);
    }
  };
  const unpublish = async (): Promise<void> => {
    setConfirm(false);
    setBusy(true);
    setSaid(null);
    try {
      const out = await siteTypes.unpublish(type.id);
      const text = out.removed ? t('siteTypeRemoved', { name: type.name }) : t('siteTypeDelistedNow', { name: type.name, count: out.artifacts });
      onChange(out.removed ? null : { ...type, unpublished: true }, text);
      setSaid({ tone: 'success', text });
    } catch (error) {
      setSaid({ tone: 'danger', text: t('siteTypeCouldNot', { error: errorText(error) }) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsGroup title={t('siteTypeManage')} data-site-type-manage="">
      {type.unpublished ? (
        <SettingsRow hint={t('siteTypeDelistedManage', { id: type.id })} />
      ) : (
        <>
          <SettingsRow label={t('siteTypeWhoSees')} hint={t('siteTypeVisibilityNote')}>
            <SettingsSegmented<SiteTypeVisibility>
              aria-label={t('siteTypeWhoSees')}
              value={type.visibility}
              disabled={busy}
              options={(['private', 'link', 'site'] as const).map((value) => ({ value, label: t(VISIBILITY_LABEL[value]) }))}
              onChange={(next) => next !== type.visibility && void change(next)}
            />
          </SettingsRow>
          <SettingsRow label={t('siteTypeUnpublish')} hint={t('siteTypeUnpublishBody')}>
            <SettingsButton variant="danger" disabled={busy} onClick={() => setConfirm(true)}>
              {t('siteTypeUnpublish')}
            </SettingsButton>
          </SettingsRow>
        </>
      )}
      {said && <SettingsRow detail={<SettingsNote tone={said.tone} {...(said.tone === 'success' ? { role: 'status' } : {})}>{said.text}</SettingsNote>} />}
      {confirm && (
        <Dialog label={t('siteTypeUnpublishTitle', { name: type.name })} onClose={() => setConfirm(false)}>
          <h2>{t('siteTypeUnpublishTitle', { name: type.name })}</h2>
          <p>{t('siteTypeUnpublishBody')}</p>
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" onClick={() => setConfirm(false)}>
              {t('cancel')}
            </button>
            <button type="button" className="oa-btn" data-danger="true" onClick={() => void unpublish()}>
              {t('siteTypeUnpublish')}
            </button>
          </div>
        </Dialog>
      )}
    </SettingsGroup>
  );
}

/** The type: its name and what it is, its facts, how to install it, its SKILL.md, and Manage. */
function TypeBody({ detail }: { detail: SiteTypeDetail }) {
  const [type, setType] = useState<SiteTypeDetail | null>(detail);
  const [gone, setGone] = useState('');
  if (!type) {
    return (
      <div data-type-page="" className="oa-set-stack">
        <SettingsGroup>
          <SettingsRow label={t('siteTypeGoneTitle')} hint={gone || t('siteTypeGone')} />
        </SettingsGroup>
      </div>
    );
  }
  return (
    <div data-type-page={type.id} className="oa-set-stack oa-site-type">
      <header className="oa-site-type-head">
        <h2>
          <span data-testid="type-page-name">{type.name}</span> <span className="oa-set-tag">v{type.version}</span> <span className="oa-set-tag">{t(VISIBILITY_LABEL[type.visibility])}</span>
        </h2>
        {type.description && (
          <p className="oa-site-type-description" data-testid="type-page-description">
            {type.description}
          </p>
        )}
      </header>
      {type.unpublished && (
        <SettingsNote tone="warning" role="status" data-testid="type-page-delisted">
          {t('siteTypeDelistedNote')}
        </SettingsNote>
      )}
      <SettingsGroup>
        <SettingsRow label={t('siteTypePublisher')}>
          <span data-testid="type-page-publisher">{publisherName(type)}</span>
        </SettingsRow>
        <SettingsRow label={t('siteTypeUpdated')}>{type.updatedAt ? ago(type.updatedAt) : '—'}</SettingsRow>
        <SettingsRow label={t('packageCapabilities')}>
          <span data-testid="type-page-capabilities" className="oa-site-fact">
            {type.capabilities.length ? type.capabilities.join(', ') : t('noCapabilities')}
          </span>
        </SettingsRow>
        <SettingsRow label={t('packageNetwork')}>
          <span data-testid="type-page-network" className="oa-site-fact">
            {type.network.length ? type.network.join(', ') : t('noNetwork')}
          </span>
        </SettingsRow>
        <SettingsRow label="sha256" detail={<code className="oa-set-code oa-site-fact">{type.sha256}</code>} />
      </SettingsGroup>
      <SettingsNote>{t('packageThirdParty')}</SettingsNote>
      {!type.unpublished && (
        <SettingsGroup title={t('siteTypeInstall')}>
          <SettingsRow
            hint={t('siteTypeInstallNote')}
            detail={
              <>
                <pre data-testid="type-page-install" className="oa-set-pre">
                  {type.install}
                </pre>
                <a href={type.packageUrl} download className="oa-set-ext">
                  <Download size={12} aria-hidden="true" />
                  {t('siteTypeDownload')}
                </a>
              </>
            }
          />
        </SettingsGroup>
      )}
      <SettingsGroup title="SKILL.md">
        <SettingsRow
          hint={t('siteTypeSkillNote')}
          detail={
            type.skill ? (
              <pre data-testid="type-page-skill" className="oa-set-pre oa-site-skill">
                {type.skill}
              </pre>
            ) : (
              <span className="oa-set-hint">{t('siteTypeNoSkill')}</span>
            )
          }
        />
      </SettingsGroup>
      {type.manages && (
        <Manage
          type={type}
          onChange={(next, said) => {
            setGone(said);
            setType(next);
          }}
        />
      )}
    </div>
  );
}

/** The page. */
export function TypePage({ detail }: { detail: SiteTypeDetail }) {
  const theme = useTheme();
  const cloud = homeBoot.cloud;
  useEffect(() => {
    // The type's name, then the site's (as the host titled the page).
    document.title = siteName ? `${detail.name} · ${siteName}` : detail.name;
  }, [detail.name]);
  return (
    <div className="oa-site">
      <section className="oa-page" data-theme={theme} aria-label={detail.name}>
        <div className="oa-scroll">
          <div className="oa-content">
            <div className="oa-heading">
              <div className="oa-title">
                <h1>
                  <a href="/" className="oa-site-home">
                    {siteName || t('homeTitle')}
                  </a>
                </h1>
              </div>
              <div className="oa-tools">{cloud ? cloud.user ? <Account cloud={cloud} /> : <SignIn /> : null}</div>
            </div>
            {cloud?.user && cloud.siteTypes && (
              <a href="/#settings/types" className="oa-set-ext oa-site-back">
                <ArrowLeft size={12} aria-hidden="true" />
                {t('siteTypesBack')}
              </a>
            )}
            <TypeBody detail={detail} />
          </div>
        </div>
      </section>
      <SiteLinks />
    </div>
  );
}

/** The type page's own CSS, on the page's tokens. */
export const TYPE_PAGE_CSS = `
.oa-site-home{color:inherit;text-decoration:none}
.oa-site-home:hover{text-decoration:underline}
.oa-site-back{display:inline-flex;margin:-8px 0 16px}
.oa-site-type-head h2{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin:0;font-size:20px;font-weight:600;line-height:28px;overflow-wrap:anywhere}
.oa-site-type-description{margin:6px 0 0;color:var(--oa-page-text-secondary);overflow-wrap:anywhere}
.oa-site-fact{overflow-wrap:anywhere}
.oa-site .oa-set-row-control{min-width:0}
.oa-site-type code.oa-site-fact{display:block;margin-top:4px;padding:4px 6px;word-break:break-all}
.oa-site-skill{max-height:60vh}
`;
