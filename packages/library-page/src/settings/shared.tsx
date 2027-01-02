/**
 * What every settings section uses: the host's way to the routes, the words and the language of numbers, a read of a
 * route that runs again when the library changes, the chrome of a section, and a few small pieces.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SettingsApi, SettingsCall } from '../api.ts';
import { usePageEnv } from '../env.tsx';
import type { Translate } from '../i18n.ts';
import type { SettingsRoute } from '../library/settings-routes.ts';
import { usePage } from '../store.ts';

/** The words of a failure: an Error's message, else the thing said. */
export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A failure's code and what it says to do (`fix`), when the host's error carries them (the daemon's answers do). */
export const errorCode = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};
export const errorFix = (error: unknown): string | undefined => {
  const fix = (error as { fix?: unknown } | null)?.fix;
  return typeof fix === 'string' && fix ? fix : undefined;
};

/** The host's settings routes, the words, and the language numbers and dates are written in. */
export function useSettings(): { api: SettingsApi; t: Translate; lang: string } {
  const { settings, t } = usePageEnv();
  // The view is drawn only when the host has routes (ArtifactsPage); a section mounted without them says so.
  if (!settings) throw new Error('the settings view needs PageEnv.settings');
  return { api: settings, t, lang: t('time.locale') };
}

/** A route's answer as a section reads it. */
export interface Read<T> {
  data: T | null;
  /** Why the last read failed ('' when it did not). */
  error: string;
  loading: boolean;
  /** Read it again now. */
  again(): void;
}

/**
 * Reads a GET route, and again when the library changes (the store's `changes`) or `again()` is called. A read that
 * a newer one overtook is dropped. `key` names the query (a change reads again).
 */
export function useRead<T>(route: SettingsRoute, init?: SettingsCall, key = ''): Read<T> {
  const { api } = useSettings();
  const changes = usePage((s) => s.changes);
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true });
  const [asked, setAsked] = useState(0);
  const latest = useRef(0);
  const initRef = useRef(init);
  initRef.current = init;
  useEffect(() => {
    const run = ++latest.current;
    setState((current) => ({ ...current, loading: true }));
    api.call<T>(route, initRef.current).then(
      (data) => run === latest.current && setState({ data, error: '', loading: false }),
      (failure: unknown) => run === latest.current && setState((current) => ({ ...current, error: errorText(failure), loading: false })),
    );
  }, [api, route, key, changes, asked]);
  const again = useCallback(() => setAsked((n) => n + 1), []);
  return { ...state, again };
}

/** A section's own chrome is the view's (SettingsView.tsx); this is what goes in it while its first read runs. */
export function Loading({ t }: { t: Translate }) {
  return (
    <p className="oa-set-loading" role="status">
      <span className="oa-spinner" aria-hidden="true" />
      {t('loading')}
    </p>
  );
}

/** How long ago a time was, in the page's language (`3 hours ago`, a date after a month); '' for one that does not parse. */
export function whenText(iso: string | null | undefined, lang: string, t: Translate, now = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return '';
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return t('whenJustNow');
  let relative: Intl.RelativeTimeFormat;
  try {
    relative = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  } catch {
    relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  }
  if (s < 3600) return relative.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return relative.format(-Math.round(s / 3600), 'hour');
  if (s < 86400 * 30) return relative.format(-Math.round(s / 86400), 'day');
  return new Date(at).toLocaleDateString(lang);
}

/** A small label beside a name (`Default`, `built in`, `v1.2.0`). */
export function Tag({ tone = 'neutral', children, title }: { tone?: 'neutral' | 'accent' | 'warning'; children: ReactNode; title?: string }) {
  return (
    <span className="oa-set-tag" data-tone={tone} title={title}>
      {children}
    </span>
  );
}

/** Saves text, or bytes, as a file in the browser. */
export function download(text: string | Uint8Array<ArrayBuffer>, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Copies text, and says so on the button for a moment. */
export function CopyBlock({ text, t, testId }: { text: string; t: Translate; testId?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="oa-set-copy" data-testid={testId}>
      <code>{text}</code>
      <button
        type="button"
        className="oa-set-btn"
        data-variant="quiet"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {});
        }}
      >
        {copied ? t('copied') : t('copy')}
      </button>
    </div>
  );
}
