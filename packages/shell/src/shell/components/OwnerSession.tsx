/**
 * The owner session as its app shows it: which conversation what the person sends goes to (its title there), and the
 * model and reasoning effort it works with. The daemon reads them from the app's own records (its profile's
 * `sessionInfo`); a part it does not know is left out.
 */

import { ExternalLink, MessagesSquare } from 'lucide-react';
import { Button } from '@openartifactsai/ui';
import { t } from '../../lib/i18n.ts';
import { openOwnerSession } from '../actions.ts';
import { useOpenOwnerMode, useOwner } from '../hooks.ts';
import { ownerSessionOf, type OpenOwnerMode, type OwnerSessionView } from '../model.ts';

/** Button/menu label for jumping to the owner session or bringing its app to the front. */
export function openSessionLabel(mode: OpenOwnerMode, app: string): string {
  return mode === 'app' ? t('openInApp', { app }) : t('openSessionInApp', { app });
}

/** The model with its effort, short (`Gemini 4 Carbon (High)`); `null` when neither is known. */
export function modelText(view: OwnerSessionView | null): string | null {
  if (!view) return null;
  if (view.model && view.effort) return t('modelWithEffort', { model: view.model, effort: view.effort });
  if (view.model) return view.model;
  return view.effort ? t('sessionEffort', { effort: view.effort }) : null;
}

/** Each known part on a line of its own, for a tooltip: the session in its app, the model, the effort. */
export function sessionTip(view: OwnerSessionView | null): string | undefined {
  if (!view || (!view.title && !view.model && !view.effort)) return undefined;
  return [
    view.title ? t('sessionInApp', { app: view.app, title: view.title }) : view.app,
    view.model ? t('sessionModel', { model: view.model }) : null,
    view.effort ? t('sessionEffort', { effort: view.effort }) : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The owner session, as the person knows it in its app; `null` with no owner. */
export function useOwnerSession(): OwnerSessionView | null {
  return ownerSessionOf(useOwner());
}

/**
 * The Ask pane's card on the owner session: its title, then its app and model with its effort (the whole in its
 * tooltip), and an action to jump to the session or bring its app to the front when available.
 */
export function OwnerSessionCard() {
  const view = useOwnerSession();
  const openMode = useOpenOwnerMode();
  if (!view || (!view.title && !view.model && !view.effort && !openMode)) return null;
  const details = [view.app, modelText(view)].filter(Boolean).join(' · ');
  const openLabel = openMode ? openSessionLabel(openMode, view.app) : '';
  return (
    <div data-testid="owner-session" title={sessionTip(view)} className="mb-3.5 flex items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 py-2">
      <MessagesSquare className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
      <div className="min-w-0 flex-1">
        {view.title ? <p className="m-0 truncate text-[13px] font-medium text-fg">{view.title}</p> : null}
        <p className="m-0 text-xs text-fg-muted [overflow-wrap:anywhere]">{details}</p>
      </div>
      {openMode ? (
        <Button
          size="sm"
          variant="secondary"
          data-testid="open-owner-session"
          title={openLabel}
          icon={<ExternalLink className="size-3" />}
          onClick={() => void openOwnerSession()}
        >
          {openMode === 'app' ? t('openInApp', { app: view.app }) : t('openSession')}
        </Button>
      ) : null}
    </div>
  );
}
