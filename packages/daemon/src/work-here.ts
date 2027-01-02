/**
 * The way back from a live artifact's page on its site to a local copy on this computer (`WORK_HERE_PARAMS`): the key
 * the daemon gives the site's page, and the page here that does the switch and says how it goes.
 *
 * The key is made with a secret of this run of the daemon. One from before a restart does no harm: the page then has a
 * button instead of starting by itself, as it does for a link that any web page could write.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { REPLICA_ROUTES, WORK_HERE_PARAMS } from '@openartifactsai/protocol';
import { productName } from './person-step.ts';

export class WorkHereKeys {
  private readonly secret = randomBytes(32);

  /** The key for one artifact; it can only mean "a local copy". */
  keyOf(id: string): string {
    return createHmac('sha256', this.secret).update(`local|${id}`).digest('base64url').slice(0, 32);
  }

  fits(id: string, key: string | null | undefined): boolean {
    const own = Buffer.from(this.keyOf(id));
    const sent = Buffer.from(key ?? '');
    return sent.length === own.length && timingSafeEqual(sent, own);
  }
}

const htmlText = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const WORDS = {
  en: {
    asks: ['Work on a local copy?', '“{title}” is edited live on {site} now. With a local copy you edit it on this computer, and changes go to {site} when it syncs.'],
    busy: ['Switching to the local copy…', 'Bringing the newest version of “{title}” to this computer.'],
    failed: ['Not switched', 'The newest version of “{title}” could not be brought to this computer, so it stays live. Your changes are on {site}.'],
    missing: ['Not on this computer', 'This computer’s library does not have this artifact. Open it on the computer it came from.'],
    go: 'Use a local copy',
    again: 'Try again',
    back: 'Back to {site}',
  },
  zh: {
    asks: ['改用本机副本？', '《{title}》现在在 {site} 上实时编辑。改用本机副本后，你改的是这台电脑上的副本，同步时才发到 {site}。'],
    busy: ['正在切换到本机副本…', '正在把《{title}》的最新内容拿到这台电脑。'],
    failed: ['没有切换', '没能把《{title}》的最新内容拿到这台电脑，所以它仍是实时编辑。你的改动都在 {site} 上。'],
    missing: ['这台电脑上没有这个作品', '这台电脑的作品库里没有它。请在原来那台电脑上打开。'],
    go: '改用本机副本',
    again: '重试',
    back: '回到 {site}',
  },
} as const;

/** What the page switches: `null` for an artifact this computer does not have. */
export interface WorkLocalPage {
  id: string;
  title: string;
  site: string;
  /** It starts by itself: the key was right. */
  goes: boolean;
  /** It is a local copy already, and is synced before it is shown: the person comes from the site's page. */
  local: boolean;
}

/** The page's policy: its own script (`nonce`), calls to this daemon, and no page around it. */
export const workLocalPolicy = (nonce: string): string =>
  `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

/** What runs in the page. It ends at the artifact's own address, which shows the local copy, or leads back to the site. */
const SCRIPT = `
const d = JSON.parse(document.getElementById('data').textContent);
const at = new URL(location.href);
for (const name of d.params) at.searchParams.delete(name);
const main = document.querySelector('main');
const back = document.getElementById('back');
if (back) back.href = at.href;
const show = (state, why) => {
  main.dataset.state = state;
  document.title = d.titles[state];
  document.querySelector('h1').textContent = d.titles[state];
  document.querySelector('p').textContent = d.texts[state];
  document.querySelector('small').textContent = why || '';
};
const post = async (route, body) => {
  const res = await fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(answer.message || res.status);
};
const go = async () => {
  show('busy');
  try {
    await post(d.mode, { id: d.id, mode: 'local' });
    // What stopped the sync is said on the artifact's page, with what to do about it.
    if (d.local) await post(d.sync, { id: d.id }).catch(() => {});
    location.replace(at.href);
  } catch (error) {
    show('failed', error.message);
  }
};
for (const button of document.querySelectorAll('button')) button.onclick = go;
if (d.goes) go();
`;

export function workLocalPage(page: WorkLocalPage | null, language: string | undefined, nonce: string): string {
  const lang = /^zh\b/i.test(language ?? '') ? 'zh' : 'en';
  const words = WORDS[lang];
  const fill = (text: string): string => text.replace('{title}', () => page?.title ?? '').replaceAll('{site}', () => page?.site ?? '');
  const state = !page ? 'missing' : page.goes ? 'busy' : 'asks';
  const [title, text] = words[state].map(fill) as [string, string];
  const states = ['asks', 'busy', 'failed'] as const;
  const data = page && {
    ...page,
    params: [WORK_HERE_PARAMS.work, WORK_HERE_PARAMS.key],
    mode: `/api/open-artifacts.${REPLICA_ROUTES.mode}`,
    sync: `/api/open-artifacts.${REPLICA_ROUTES.sync}`,
    titles: Object.fromEntries(states.map((key) => [key, fill(words[key][0])])),
    texts: Object.fromEntries(states.map((key) => [key, fill(words[key][1])])),
  };
  return `<!doctype html>
<html lang="${lang === 'zh' ? 'zh-CN' : 'en'}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="referrer" content="same-origin">
<title>${htmlText(title)} · ${htmlText(productName())}</title>
<style>
:root { color-scheme: light dark; font: 15px/1.6 system-ui, sans-serif; }
body { display: grid; min-height: 100vh; margin: 0; place-content: center; text-align: center; padding: 0 24px; }
h1 { font-size: 20px; margin: 0 0 6px; }
p { margin: 0 auto; max-width: 34em; opacity: .72; overflow-wrap: anywhere; }
small { display: block; margin: 8px auto 0; max-width: 44em; font-size: 12px; opacity: .6; overflow-wrap: anywhere; }
nav { display: flex; gap: 14px; justify-content: center; align-items: center; margin-top: 20px; }
button { font: inherit; font-weight: 500; padding: 6px 16px; border: 0; border-radius: 999px; background: CanvasText; color: Canvas; cursor: pointer; }
a { color: inherit; opacity: .8; }
[data-state=asks] .again, [data-state=failed] .go, [data-state=busy] nav { display: none; }
</style>
<main data-state="${state}">
<h1>${htmlText(title)}</h1>
<p role="status">${htmlText(text)}</p>
<small></small>
${page ? `<nav><button class="go">${htmlText(words.go)}</button><button class="again">${htmlText(words.again)}</button><a id="back" href="#">${htmlText(fill(words.back))}</a></nav>` : ''}
</main>
${data ? `<script type="application/json" id="data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>\n<script nonce="${nonce}">${SCRIPT}</script>` : ''}
</html>
`;
}
