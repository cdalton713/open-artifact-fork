/**
 * The settings view, the page's Settings tab (under its title and tabs, in place of the library): the sections on the
 * left (a row of pills on a narrow page), and the section on screen on the right: its title, a line about it, and its
 * groups. The shared sections read and write through the host's settings routes
 * (`PageEnv.settings`); a host's own section draws itself with the same building blocks (primitives.tsx).
 */
import { Component, useEffect, useLayoutEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { usePageEnv } from '../env.tsx';
import type { Key, Translate } from '../i18n.ts';
import { Icon, ICON } from '../look.tsx';
import { usePage } from '../store.ts';
import { AboutSection } from './AboutSection.tsx';
import { AccessSection } from './AccessSection.tsx';
import { LanguageSection } from './LanguageSection.tsx';
import { ModelsSection } from './ModelsSection.tsx';
import { SettingsNote } from './primitives.tsx';
import { SendTargetsSection } from './SendTargets.tsx';
import { SharingSection } from './SharingSection.tsx';
import { StatisticsSection } from './StatisticsSection.tsx';
import { TypesSection } from './TypesSection.tsx';
import { UsageSection } from './UsageSection.tsx';

/** A section every host can show. */
export type SharedSettingsSection = 'sharing' | 'send' | 'models' | 'access' | 'usage' | 'types' | 'statistics' | 'language' | 'about';

/** A host's own section: its id (also what `openSettings` takes), its name and icon in the list, a line about it, and its content. */
export interface HostSettingsSection {
  id: string;
  label: string;
  icon?: ReactNode;
  description?: string;
  render(): ReactNode;
}

/** A section of the view: a shared one by id, or a host's own. */
export type SettingsSectionEntry = SharedSettingsSection | HostSettingsSection;

/** The shared sections, in their order: what a host without its own shows. */
export const DEFAULT_SETTINGS_SECTIONS: readonly SharedSettingsSection[] = Object.freeze(['sharing', 'send', 'models', 'access', 'usage', 'types', 'statistics', 'language', 'about']);

const SHARED: Record<SharedSettingsSection, { label: Key; description: Key; icon: ReactNode }> = {
  sharing: { label: 'settingsSharing', description: 'settingsSharingSub', icon: ICON.globe },
  send: { label: 'settingsSend', description: 'settingsSendSub', icon: ICON.send },
  models: { label: 'modelsHeading', description: 'settingsModelsSub', icon: ICON.model },
  access: { label: 'settingsAccess', description: 'settingsAccessSub', icon: ICON.shield },
  usage: { label: 'modelsUsage', description: 'settingsUsageSub', icon: ICON.usage },
  types: { label: 'settingsTypes', description: 'settingsTypesSub', icon: ICON.types },
  statistics: { label: 'settingsStatistics', description: 'settingsStatisticsSub', icon: ICON.statistics },
  language: { label: 'settingsLanguage', description: 'settingsLanguageSub', icon: ICON.language },
  about: { label: 'settingsAbout', description: 'settingsAboutSub', icon: ICON.info },
};

/** A page narrower than this shows the sections as a row of pills over the section on screen. */
const NARROW_PAGE = 720;

/** A section as the view draws it. */
interface Resolved {
  id: string;
  label: string;
  icon: ReactNode;
  description: string;
  render(start?: string): ReactNode;
}

function resolve(entry: SettingsSectionEntry, t: Translate, canCreate: boolean, browserKeys: boolean, gallery: boolean, languages: boolean): Resolved | null {
  if (typeof entry !== 'string') return { id: entry.id, label: entry.label, icon: entry.icon ?? <Icon d={ICON.gear} size={16} />, description: entry.description ?? '', render: entry.render };
  const shared = SHARED[entry];
  // Only a host that keeps a choice of language has that section. Send targets are this computer's: a site's page
  // (keys kept in this browser) has none.
  if (!shared || (entry === 'language' && !languages) || (entry === 'send' && browserKeys)) return null;
  const render = (start?: string): ReactNode => {
    switch (entry) {
      case 'sharing':
        return <SharingSection />;
      case 'send':
        return <SendTargetsSection start={start} />;
      case 'models':
        return <ModelsSection />;
      case 'access':
        return <AccessSection />;
      case 'usage':
        return <UsageSection />;
      case 'types':
        return <TypesSection canCreate={canCreate} gallery={gallery} />;
      case 'statistics':
        return <StatisticsSection />;
      case 'language':
        return <LanguageSection />;
      case 'about':
        return <AboutSection />;
    }
  };
  // Keys kept in this browser (a site's page): Models says where they are, and Access & limits has only the models' part.
  const description = browserKeys && entry === 'models' ? t('browserModelsSub') : browserKeys && entry === 'access' ? t('browserAccessSub') : t(shared.description);
  return { id: entry, label: t(shared.label), icon: <Icon d={shared.icon} size={16} />, description, render };
}

/** A section that throws (an answer it did not expect) says so in its place; the rest of the view keeps working. */
class SectionBoundary extends Component<{ t: Translate; children: ReactNode }, { error: string }> {
  override state = { error: '' };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('Open Artifacts settings:', error, info.componentStack);
  }
  override render() {
    if (this.state.error) return <SettingsNote tone="danger">{this.props.t('settingsSectionFailed', { error: this.state.error })}</SettingsNote>;
    return this.props.children;
  }
}

/** Props of {@link SettingsView}. */
export interface SettingsViewProps {
  /** The sections, in order (default {@link DEFAULT_SETTINGS_SECTIONS}). */
  sections?: readonly SettingsSectionEntry[];
  /** The page can start a session (the Types section's "New" buttons). */
  canCreate: boolean;
  /** The page has the gallery: the connected sites' types are there, and the Types section links to it. */
  gallery?: boolean;
}

/**
 * The view. It shows the store's section (`settings`), the first one when that names none of them. After a `/`, a
 * section may be told where to start: `send/<service>` opens the steps that set up a target there.
 */
export function SettingsView({ sections = DEFAULT_SETTINGS_SECTIONS, canCreate, gallery = false }: SettingsViewProps) {
  const { t, settings } = usePageEnv();
  const [at, start] = usePage((s) => s.settings ?? '').split('/');
  const openSettings = usePage((s) => s.openSettings);
  const entries = sections.map((entry) => resolve(entry, t, canCreate, !!settings?.browserKeys, gallery, !!settings?.language)).filter((entry): entry is Resolved => entry !== null);
  const current = entries.find((entry) => entry.id === at) ?? entries[0];
  const root = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  // The page's width decides, not the window's: a host may show the page in a narrow panel of a wide window. (A CSS
  // container would do it too, but could make the page's dialogs and menus place themselves inside it.)
  useLayoutEffect(() => {
    const page = root.current?.closest('.oa-page') ?? root.current;
    if (!page) return;
    const measure = () => setNarrow(page.getBoundingClientRect().width < NARROW_PAGE);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    return () => observer.disconnect();
  }, []);
  // The store names the section on screen (a host keeps its address in step with it).
  useEffect(() => {
    if (current && at !== current.id) openSettings(current.id);
  }, [current?.id, at, openSettings]);
  // On a narrow page the pills scroll sideways: keep the one on screen in view (it may come from the address).
  useEffect(() => {
    if (!narrow || !current) return;
    const pill = root.current?.querySelector<HTMLElement>(`.oa-set-nav-item[data-section="${CSS.escape(current.id)}"]`);
    pill?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [narrow, current?.id]);
  return (
    <div ref={root} className="oa-set" data-testid="settings-view" data-section={current?.id} data-narrow={narrow}>
      <div className="oa-set-layout">
        <nav className="oa-set-nav" aria-label={t('settings')}>
          {entries.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="oa-set-nav-item"
              data-section={entry.id}
              aria-current={entry.id === current?.id ? 'page' : undefined}
              onClick={() => entry.id !== current?.id && openSettings(entry.id)}
            >
              {entry.icon}
              <span>{entry.label}</span>
            </button>
          ))}
        </nav>
        {current && (
          <section className="oa-set-main" aria-labelledby="oa-set-section-title" data-settings-section={current.id}>
            <header className="oa-set-section-head">
              <h2 id="oa-set-section-title">{current.label}</h2>
              {current.description && <p>{current.description}</p>}
            </header>
            <SectionBoundary key={current.id} t={t}>
              {current.render(start)}
            </SectionBoundary>
          </section>
        )}
      </div>
    </div>
  );
}
