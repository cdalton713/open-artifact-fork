import { uiText } from '../i18n/locale.ts';

const KINDS = new Map([
  ['slides', uiText('Slide deck')],
  ['motion', uiText('Motion')],
  ['docs', uiText('Doc')],
  ['design', uiText('Design')],
  ['data', uiText('Dashboard')],
  ['whiteboard', uiText('Whiteboard')],
]);

/** What to call a linked artifact: its title, else what kind of artifact it is. */
export const artifactName = (info: { title: string; type: string } | undefined): string =>
  info?.title.trim() || (KINDS.get(info?.type ?? '') ?? uiText('Artifact'));
