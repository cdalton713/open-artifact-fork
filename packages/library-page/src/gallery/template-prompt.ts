/**
 * The prompt in a template's details ("Ask your agent") has the person's agent make an artifact with exactly this
 * template. The person pastes it into any app where Open Artifacts is installed and says what to make after it; the
 * agent asks for what else the template needs. The start form's prompt says what was filled in too (start-prompt.ts).
 *
 * The prompt names the template by its address, which the agent passes on as it is: a marketplace's template as
 * `open-artifacts://type/<slug>@<marketplace>` (its card's key), so the daemon finds the type installed from that
 * entry whatever its id here, and, on a computer where it is not installed, the agent gets the link that opens it for
 * the person to install; any other by its id on this computer. Nothing is installed or sent from here.
 */
import { entryKey, parseMarketplaceInstallSource, typeUrl } from '@openartifactsai/protocol';
import { en, fill, ko, ptBR, zh, type Translate } from '../i18n.ts';
import { PROMPT_LANGUAGES, type PromptLanguage } from '../languages.ts';
import { isInstalledCard, type GalleryCard } from './logic.ts';

/** The entry a type was installed from (`types.json`'s source, `<marketplace>:<slug>@<at>`), as `<slug>@<marketplace>`; else null. */
export function entryOfInstall(installedFrom: string | undefined | null): string | null {
  const from = installedFrom ? parseMarketplaceInstallSource(installedFrom) : null;
  return from ? entryKey(from.slug, from.marketplace) : null;
}

/**
 * The address a card's prompt names it by: a marketplace's entry by its key; a type of this computer by the entry it
 * was installed from, else its id; a site's type by its id here once installed. Null: nothing names it (a site's type
 * not installed here), so it has no prompt.
 */
export function cardTypeUrl(card: Pick<GalleryCard, 'key' | 'source' | 'local'>): string | null {
  if (card.source.kind === 'marketplace') return typeUrl(card.key);
  if (!card.local) return null;
  return typeUrl(entryOfInstall(card.local.installedFrom) ?? card.local.id);
}

/**
 * The address a card's Copy prompt has: {@link cardTypeUrl}, but for one an agent could not use by it (its id is another
 * type's here, or the app that carries Open Artifacts does not offer it).
 */
export const cardPromptUrl = (card: Pick<GalleryCard, 'key' | 'source' | 'local' | 'standing' | 'blocked'>): string | null =>
  card.standing === 'clash' || card.blocked ? null : cardTypeUrl(card);

/**
 * Whether the person's agent can use a card's template as it stands: one that is here, and an official one that is not,
 * which the agent installs first. Any other has to be installed by the person.
 */
export const agentCanUse = (card: Pick<GalleryCard, 'source' | 'standing' | 'local'>): boolean =>
  isInstalledCard(card) || (card.source.kind === 'marketplace' && card.source.official);

/** The address of an installed type's prompt, from its tile: the entry it was installed from, else its id. */
export const tileTypeUrl = (tile: { id: string; entry?: string }): string => typeUrl(tile.entry ?? tile.id);

/** Use the selected language for the prompt too when we have its translation. Auto leaves the choice to the agent. */
function promptWords(t: Translate, language: PromptLanguage): Translate {
  const words = language === 'zh-CN' ? zh : language === 'en' ? en : language === 'pt-BR' ? ptBR : language === 'ko' ? ko : null;
  return words ? (key, params) => fill(words[key], params) : t;
}

function languageRule(t: Translate, language: PromptLanguage): string {
  return language ? t('template.promptLanguage', { language: PROMPT_LANGUAGES[language] }) : t('template.promptAuto');
}

export function templatePrompt(t: Translate, name: string, url: string, language: PromptLanguage = ''): string {
  const words = promptWords(t, language);
  return words('template.prompt', { name: name.replace(/\s+/g, ' ').trim(), url, language: languageRule(words, language) });
}

/** Preserve the person's edits, even when they rewrote the template name or the request line. */
export function changePromptLanguage(t: Translate, { name, url }: { name: string; url: string }, text: string, from: PromptLanguage, to: PromptLanguage): string {
  const oldPrompt = templatePrompt(t, name, url, from);
  const newPrompt = templatePrompt(t, name, url, to);
  if (!text.trim()) return newPrompt;
  if (text.startsWith(oldPrompt)) return newPrompt + text.slice(oldPrompt.length);
  const before = languageRule(promptWords(t, from), from);
  const after = languageRule(promptWords(t, to), to);
  // Only replace a line we supplied. Keep handwritten instructions and source text intact.
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.trim() === before);
  if (at < 0) lines.unshift(after);
  else lines[at] = after;
  return lines.join('\n');
}
