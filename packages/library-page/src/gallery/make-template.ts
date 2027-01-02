/**
 * "Make a template"'s prompt (MakeTemplate.tsx): the person's sentence, then how their agent makes the template from
 * it (`/open-artifacts new-template`, the skill's `reference/new-template.md`, or its published copy), in the page's
 * language.
 */
import { AUTHORING_GUIDE_URL } from '@openartifactsai/protocol';
import type { Translate } from '../i18n.ts';

/** The prompt for the person's agent. */
export function makeTemplatePrompt(t: Translate, what: string): string {
  return t('makeTemplate.prompt', { what: what.trim(), guide: AUTHORING_GUIDE_URL['new-template'] });
}
