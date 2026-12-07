/**
 * Translating the page for the viewer: the bar's Translate button.
 *
 * The Shell asks the page (`translate {action: 'probe'}`) every {@link PROBE_EVERY_MS} until it has asked
 * {@link PROBES} times, so a page that draws its words late is still heard. When the page is in another language than
 * the viewer's and can be translated, the bar offers Translate. The Shell makes the translator itself when the browser
 * lets it (downloading the language pack shows on the button), then has the page send its text up to it
 * (`translate_text`); otherwise the page translates itself. Show original puts the page's own words back.
 */

import { create } from 'zustand';
import type { TranslateStatus } from '@openartifactsai/protocol';
import { errorToast } from '@openartifactsai/ui';
import { t } from '../lib/i18n.ts';
import {
  TRANSLATE_START, afterProbe, baseLanguage, downloadPercent, progressPercent, translatableTexts, translateFailure, translatorNotReady,
  type TranslateView,
} from './model.ts';
import { toPage } from './bridge.ts';

/**
 * Translate is hidden for now: the Shell does not ask the page what language it is in, and the bar offers nothing.
 * Set to true to offer it again, and the same constant in e2e/page-viewer.test.mjs.
 */
export const OFFER_TRANSLATE = false;

const PROBE_EVERY_MS = 1200;
const PROBES = 15;
/** How long the language pack may go without progress before the Shell gives up making the translator. */
const MAKE_MS = 60_000;
/** The Shell's translator is let go after this long unused, or this long in all, or after this many texts. */
const IDLE_MS = 30_000;
const LIFE_MS = 10 * 60_000;
const MOST_TEXTS = 4096;

interface Translator {
  translate(text: string): Promise<string>;
  destroy?(): void;
}
interface TranslatorApi {
  create(options: { sourceLanguage: string; targetLanguage: string; monitor(target: EventTarget): void }): Promise<Translator>;
}

export const useTranslate = create<TranslateView>(() => TRANSLATE_START);

/** The language the viewer reads. */
export const viewerLanguage = (): string => (typeof navigator !== 'undefined' && navigator.language) || 'en';

/** Which page document this is (a new one comes with each reload): work for an older one is dropped. */
let pageGen = 0;
let probes = 0;
/** The page said it can be translated: later probes no longer change that, unless it is now in the viewer's language. */
let settled = false;
/** The viewer pressed Translate and it has not ended. */
let started = false;
/** Each press of Translate; a translator that comes after a newer press (or a new page) is let go. */
let tries = 0;
/** Presses in a row that failed because the translator was not ready. */
let notReady = 0;

/** The translator the Shell holds for the page it was made for. */
let held: { translator: Translator; gen: number; texts: number; idle: ReturnType<typeof setTimeout>; life: ReturnType<typeof setTimeout> } | null = null;

function letGo(): void {
  if (!held) return;
  const { translator, idle, life } = held;
  held = null;
  clearTimeout(idle);
  clearTimeout(life);
  try {
    translator.destroy?.();
  } catch {
    // already gone
  }
}

function hold(translator: Translator): void {
  letGo();
  held = { translator, gen: pageGen, texts: 0, idle: setTimeout(letGo, IDLE_MS), life: setTimeout(letGo, LIFE_MS) };
}

const set = (patch: Partial<TranslateView>): void => useTranslate.setState(patch);
const ended = (patch: Partial<TranslateView>): void => set({ progress: null, download: null, ...patch });

/** A new page document (or none): forget its translation, let go of the translator, and ask the new one again. */
export function resetTranslation(): void {
  pageGen++;
  probes = 0;
  settled = false;
  started = false;
  tries++;
  notReady = 0;
  letGo();
  useTranslate.setState(TRANSLATE_START, true);
}

/** Starts asking the page (while `hasPage`) what language it is in; returns a function that stops. */
export function startProbing(hasPage: () => boolean): () => void {
  if (!OFFER_TRANSLATE) return () => {};
  const timer = setInterval(() => {
    if (!hasPage() || probes >= PROBES) return;
    probes++;
    toPage({ openArtifacts: 'translate', action: 'probe', target: viewerLanguage() });
  }, PROBE_EVERY_MS);
  return () => clearInterval(timer);
}

/** `translate_status` from the page. */
export function onTranslateStatus(status: TranslateStatus, fresh: boolean): void {
  if (fresh) return resetTranslation();
  if (typeof status.usable === 'boolean') {
    const next = afterProbe(useTranslate.getState(), status, settled, viewerLanguage());
    if (!next) return;
    settled = next.settled;
    useTranslate.setState(next.view, true);
    return;
  }
  switch (status.state) {
    case 'translating':
      set({ phase: 'translating', download: null, ...(progressPercent(status.progress) === null ? {} : { progress: status.progress }) });
      return;
    case 'downloading': {
      if (!started) return;
      const percent = progressPercent(status.progress);
      set({ phase: 'downloading', ...(percent === null ? {} : { download: Math.max(useTranslate.getState().download ?? 0, percent) }) });
      return;
    }
    case 'translated':
      started = false;
      letGo();
      notReady = 0;
      ended({ phase: 'translated', retry: false });
      return;
    case 'reverted':
    case 'error':
      if (status.state === 'error' && started) errorToast(t(translateFailure(typeof status.error === 'string' ? status.error : '')));
      started = false;
      letGo();
      notReady = 0;
      ended({ phase: 'idle', retry: false });
      return;
    default:
  }
}

/** `translate_text` from the page: translated with the Shell's translator, in order. */
export function onTranslateText(id: unknown, texts: unknown): void {
  if (typeof id !== 'number' || !Number.isFinite(id)) return;
  const gen = pageGen;
  const answer = (fields: { texts?: string[]; error?: string }): void => {
    if (gen === pageGen) toPage({ openArtifacts: 'translate_text_r', id, ...fields });
  };
  const translator = held && held.gen === gen ? held : null;
  if (!translator) return answer({ error: 'no-engine' });
  if (!translatableTexts(texts)) return answer({ error: 'bad-request' });
  translator.texts += texts.length;
  if (translator.texts > MOST_TEXTS) {
    letGo();
    return answer({ error: 'cap' });
  }
  clearTimeout(translator.idle);
  translator.idle = setTimeout(letGo, IDLE_MS);
  void (async () => {
    try {
      const out: string[] = [];
      for (const text of texts) out.push(await translator.translator.translate(text));
      answer({ texts: out });
    } catch (error) {
      answer({ error: error instanceof Error ? error.name : 'unknown' });
    }
  })();
}

/** Makes the browser's translator, telling `onPercent` how the language pack's download goes. */
async function makeTranslator(api: TranslatorApi, source: string, target: string, onPercent: (percent: number | null) => void): Promise<{ ready: Translator } | { error: string }> {
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let giveUp: () => void = () => {};
  const late = new Promise<'timeout'>((resolve) => {
    giveUp = () => resolve('timeout');
  });
  const wait = (): void => {
    clearTimeout(timer);
    timer = setTimeout(giveUp, MAKE_MS);
  };
  wait();
  try {
    const making = api.create({
      sourceLanguage: source,
      targetLanguage: target,
      monitor: (monitor) =>
        monitor.addEventListener('downloadprogress', (ev) => {
          if (over) return;
          wait();
          onPercent(downloadPercent(ev as ProgressEvent));
        }),
    });
    const made = await Promise.race([making, late]);
    if (made === 'timeout') {
      // It may still come: let it go then.
      making.then((came) => came.destroy?.(), () => undefined);
      return { error: 'engine-timeout' };
    }
    return { ready: made };
  } catch (error) {
    return { error: error instanceof Error ? error.name : 'unknown' };
  } finally {
    over = true;
    clearTimeout(timer);
  }
}

/** Translate: with the Shell's translator when the browser gives it one, else the page's own. */
export async function translatePage(): Promise<void> {
  const { lang } = useTranslate.getState();
  const target = viewerLanguage();
  started = true;
  ended({ phase: 'translating', retry: false });
  const api = (globalThis as { Translator?: TranslatorApi }).Translator;
  if (!api || !lang) {
    toPage({ openArtifacts: 'translate', action: 'translate', target });
    return;
  }
  const attempt = ++tries;
  const gen = pageGen;
  const current = (): boolean => attempt === tries && started && gen === pageGen;
  const made = await makeTranslator(api, baseLanguage(lang), target, (percent) => {
    if (!current()) return;
    set({ phase: 'downloading', ...(percent === null ? {} : { download: Math.max(useTranslate.getState().download ?? 0, percent) }) });
  });
  if (!current()) {
    if ('ready' in made) made.ready.destroy?.();
    return;
  }
  if ('ready' in made) {
    hold(made.ready);
    toPage({ openArtifacts: 'translate', action: 'translate', target, engineHost: true });
    return;
  }
  started = false;
  notReady = translatorNotReady(made.error) ? notReady + 1 : 0;
  const retry = notReady === 1;
  ended({ phase: 'idle', retry });
  errorToast(retry ? t('translateNotReady') : t(translateFailure(made.error)));
}

/** Show original. */
export function showOriginal(): void {
  toPage({ openArtifacts: 'translate', action: 'revert', target: viewerLanguage() });
}
