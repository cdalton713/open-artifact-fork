/**
 * The line a person can type in any agent's conversation instead of pressing Start: `/open-artifacts <template>
 * <material>`, then only what differs from the template's defaults (`Label: value`, separated by semicolons) and what
 * else they want. The start form shows it as the form is filled in, with a copy button.
 *
 * It is short on purpose: the prompt (start-prompt.ts) says everything, this says what a person would. It is only ever
 * copied, never sent (`artifacts.ask` knows a start request by the prompt's own words). A long text (a pasted
 * transcript) goes after the line, on its own, and the line says so. Files cannot go with a line of text: their names
 * are said, and the form tells the person to attach them (`files`).
 */
import { isAutoOption, isAutoPrompt, typeIdOf } from '@openartifactsai/protocol';
import type { Translate } from './i18n.ts';
import { PROMPT_LANGUAGES } from './languages.ts';
import { initialStartForm, selectStartPrompt, startFormLayout, type StartField, type StartFormState, type StartFormView } from './start-form.ts';
import { baseName, isLong } from './start-prompt.ts';

export interface StartCommand {
  text: string;
  /** The names of the files added to the form, which the person attaches in the conversation themself. */
  files: string[];
}

const isText = (field: StartField): boolean => field.type !== 'select' && field.type !== 'boolean' && field.type !== 'files';

/**
 * The name the line gives a template, from its prompt's address (`form.url`), so the two always agree: a marketplace's
 * template is `<slug>@<marketplace>` before and after it is installed, whatever its id here, and the line works on
 * another computer too; any other is its id on this computer.
 */
export const commandName = (url: string): string => typeIdOf(url) ?? url;

/** {@link StartCommand} of `view` filled in as `state`. `type`: the template as the skill takes it ({@link commandName}). */
export function startCommand(t: Translate, view: StartFormView, state: StartFormState, type: string): StartCommand {
  const initial = initialStartForm(view);
  const layout = startFormLayout(view);
  const note = state.note.trim();
  const files: string[] = [];
  const said: string[] = [];
  const long: Array<{ label: string; text: string }> = [];
  const put = (label: string, value: string) => said.push(`${label}${t('start.colon')}${value}`);
  /** A text in the line, or after it when it is long. */
  const say = (label: string, text: string) => {
    if (!isLong(text)) return put(label, text);
    long.push({ label, text });
    put(label, t('start.below'));
  };
  const textOf = (field: StartField): string => {
    const value = state.values[field.id];
    return typeof value === 'string' ? value.trim() : '';
  };
  /** What a field says that the template does not start with by itself. */
  const field = (f: StartField) => {
    files.push(...(state.files[f.id] ?? []).map((file) => file.name));
    if (f.type === 'boolean') {
      if ((state.values[f.id] === true) !== (f.default === true)) put(f.label, t(state.values[f.id] === true ? 'start.yes' : 'start.no'));
      return;
    }
    const value = textOf(f);
    const usual = typeof initial.values[f.id] === 'string' ? (initial.values[f.id] as string).trim() : '';
    if (value === usual) return;
    if (f.type === 'select') {
      if (isAutoOption(value) && isAutoOption(usual)) return;
      return put(f.label, value ? (f.optionNames?.[value] ?? value) : t('start.auto'));
    }
    if (!value) return put(f.label, t('start.none'));
    say(f.label, value);
  };

  // What it is made from comes right after the template's name, as a person would say it; a stand-in shows where it goes.
  const material = layout.main.find(isText);
  const given = layout.bare ? note : material ? textOf(material) : '';
  const label = layout.bare ? t('start.what') : (material?.label ?? '');
  const attached = material ? (state.files[material.id] ?? []) : [];
  if (given && isLong(given)) say(label, given);
  files.push(...attached.map((file) => file.name));

  const prompt = view.prompts.length > 1 && state.prompt !== initial.prompt ? view.prompts.find((p) => p.id === state.prompt) : undefined;
  if (prompt && !isAutoPrompt(prompt)) put(t('start.prompt'), prompt.name);
  const usualBase = state.prompt !== initial.prompt ? selectStartPrompt(view, initial, state.prompt ?? '').base : initial.base;
  if (state.base && state.base !== usualBase) put(t('start.base'), baseName(t, state.base));
  for (const f of layout.main) if (f !== material) field(f);
  if (layout.language) field(layout.language);
  else if (state.language) put(t('start.language'), PROMPT_LANGUAGES[state.language]);
  for (const f of layout.more) field(f);
  if (files.length) put(t('start.attached'), files.join(', '));
  if (note && !layout.bare) {
    if (isLong(note)) say(t('start.also'), note);
    else said.push(note);
  }

  const start = given && !isLong(given) ? given : !given && label && !attached.length ? `<${label}>` : '';
  const line = ['/open-artifacts', type, start, said.join(t('start.semicolon'))].filter(Boolean).join(' ');
  // One long text needs no heading: the line has just said what it is.
  const after = long.map(({ label: heading, text }) => (long.length > 1 ? `${heading}${t('start.colon').trimEnd()}\n${text}` : text));
  return { text: [line, ...after].join('\n\n'), files };
}
