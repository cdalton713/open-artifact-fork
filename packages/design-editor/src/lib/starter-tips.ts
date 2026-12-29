import { uiText } from '../i18n/locale.ts';

/** Tips that apply to the available input device and the sharing controls. */
export function starterTips(touch: boolean, canEdit: boolean, limitSharing = false): string[] {
  const collaborative = canEdit || !limitSharing;
  const tips: string[] = [];
  if (!touch) tips.push(uiText('Double-click text to edit it.'));
  tips.push(uiText('Comment on any part, and the agent can revise it.'));
  if (!limitSharing) tips.push(uiText('Invite people to view, comment, or edit.'));
  if (collaborative) tips.push(uiText('Use @ in a comment to mention someone.'));
  if (!touch) tips.push(uiText('Drag in an image from your computer.'));
  tips.push(uiText('Every edit saves automatically.'));
  if (collaborative) tips.push(uiText('People you share with see your changes live.'));
  tips.push(uiText('Drag an artboard by its title to move it.'));
  tips.push(uiText('Select any element to comment on it.'));
  return tips;
}
