/**
 * The home page's notice of an official template version that was withdrawn (`marketplaces.withdrawn`; protocol
 * `marketplace-signature.ts`): what is wrong with it in the maintainers' words, what became of it on this computer, and
 * the artifacts that were made with it, to look through. It stays until the person puts it away.
 *
 *   The template “Brief” 1.3.0 was withdrawn                  Learn more  [See the update] [OK]
 *   It sent agents to a page that is not ours. This computer has 1.3.1 now.
 *   Look through what was made with it (2) for links, text or files you did not ask for:
 *   Weekly plan · Launch notes
 *
 * Read when the home page is shown and whenever the library says its types changed. A page that cannot read it (an older
 * daemon, a site's page) shows nothing.
 */
import { withdrawnReason, type WithdrawnNotice } from '@openartifactsai/protocol';
import { useEffect, useState } from 'react';
import { usePageEnv } from '../env.tsx';
import { errorText } from '../settings/shared.tsx';
import { usePage } from '../store.ts';
import { Action } from '../updates.tsx';
import { withdrawnOf } from './logic.ts';

export function WithdrawnNotices() {
  const { t, settings } = usePageEnv();
  const api = settings && !settings.browserKeys && !settings.browserMedia ? settings : undefined;
  const changes = usePage((s) => s.templateChanges);
  const showToast = usePage((s) => s.showToast);
  const [notices, setNotices] = useState<WithdrawnNotice[]>([]);
  useEffect(() => {
    if (!api) return;
    let live = true;
    api.call<unknown>('marketplaces.withdrawn').then(
      (answer) => live && setNotices(withdrawnOf(answer)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, changes]);

  const dismiss = async (notice: WithdrawnNotice) => {
    try {
      await api!.call('marketplaces.withdrawn.dismiss', { body: { digest: notice.digest } });
      setNotices((all) => all.filter((n) => n.digest !== notice.digest));
    } catch (failure) {
      showToast(t('withdrawn.notKept', { error: errorText(failure) }), 'error');
    }
  };
  return notices.map((notice) => <Notice key={notice.digest} notice={notice} lang={t('time.locale')} onDismiss={() => dismiss(notice)} />);
}

function Notice({ notice, lang, onDismiss }: { notice: WithdrawnNotice; lang: string; onDismiss(): Promise<void> }) {
  const { t } = usePageEnv();
  const artifacts = usePage((s) => s.artifacts);
  const open = usePage((s) => s.open);
  const openGallery = usePage((s) => s.openGallery);
  const [busy, setBusy] = useState(false);
  const became =
    notice.state === 'replaced'
      ? t('withdrawn.replaced', { version: notice.to ?? '' })
      : notice.state === 'gone'
        ? t('withdrawn.gone')
        : notice.newer
          ? t('withdrawn.offNewer', { version: notice.newer })
          : t('withdrawn.off');
  const rest = notice.count - notice.artifacts.length;
  return (
    <section className="oau-panel oa-withdrawn" role="alert" data-testid="template-withdrawn" data-template={notice.slug} data-state={notice.state}>
      <div className="oau-head">
        <div className="oau-head-text">
          <div className="oau-title">{t('withdrawn.title', { name: notice.name, version: notice.version })}</div>
          <div className="oau-text" dir="auto">
            {withdrawnReason(notice, lang)}
          </div>
          <div className="oau-text">
            {became}
            {notice.url && (
              <>
                {' '}
                <a className="oa-glink" href={notice.url} target="_blank" rel="noopener noreferrer">
                  {t('withdrawn.more')}
                </a>
              </>
            )}
          </div>
        </div>
        <div className="oau-actions">
          {notice.newer && (
            <Action primary onClick={() => openGallery(`${notice.slug}@open-artifacts`)}>
              {t('withdrawn.see')}
            </Action>
          )}
          <Action
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onDismiss().finally(() => setBusy(false));
            }}
          >
            {t('withdrawn.ok')}
          </Action>
        </div>
      </div>
      {notice.count > 0 && (
        <div className="oa-withdrawn-made">
          <div className="oau-text">{t('withdrawn.made', { count: String(notice.count) })}</div>
          <ul>
            {notice.artifacts.map((made) => {
              const artifact = artifacts.find((a) => a.id === made.id);
              return (
                <li key={made.id}>
                  {artifact ? (
                    <button type="button" className="oa-glink" onClick={() => void open(artifact)}>
                      {made.title}
                    </button>
                  ) : (
                    made.title
                  )}
                </li>
              );
            })}
            {rest > 0 && <li>{t('withdrawn.rest', { count: String(rest) })}</li>}
          </ul>
          <div className="oau-text">{t('withdrawn.agent')}</div>
        </div>
      )}
    </section>
  );
}
