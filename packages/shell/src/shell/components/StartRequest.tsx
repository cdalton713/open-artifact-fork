/**
 * The first request the person made on the type's start form (`ShellBoot.startRequest`), on the artifact's page: the
 * empty state shows it in place of "what should it be?", and the Ask pane shows it on top while it waits. It reaches an
 * agent the ways a request from this page does while no session has the artifact: handed over here (a session online,
 * or an app's new session, whose first words it is), or copied as the prompt that has a session adopt the artifact.
 *
 * Whether it still waits: the boot says it did when the page opened; the artifact's requests (`ArtifactRequest`, by its
 * `start_` id) say when a session took it, and an owner means one has.
 */
import { START_REQUEST_PREFIX } from '@openartifactsai/protocol';
import { Copy } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@openartifactsai/ui';
import { copyText } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { useOwner } from '../hooks.ts';
import { useBoot, useShell } from '../store.ts';

/** The start request of this artifact (on this computer), and whether it still waits for a session; null: none. */
export function useStartRequest(): { text: string; waiting: boolean } | null {
  const boot = useBoot();
  const owner = useOwner();
  const state = useShell((s) => s.artifact?.requests?.find((r) => r.id.startsWith(START_REQUEST_PREFIX))?.state);
  if (!boot.startRequest || boot.cloud || boot.typeServer) return null;
  return { text: boot.startRequest, waiting: !owner && (state === undefined || state === 'waiting') };
}

/** The request as the person wrote it on the form: text, never markup, scrolling when long. */
export function StartRequestText({ text }: { text: string }) {
  return (
    <pre
      data-testid="start-request"
      className="m-0 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-2 px-3 py-2.5 font-sans text-[13px] leading-relaxed text-fg"
    >
      {text}
    </pre>
  );
}

/**
 * The Ask pane's card: the request, where it stands, and (while it waits) the prompt to copy into any agent session.
 * `handed`: an app was opened with the message filled in, whose notice above says the rest.
 */
export function StartRequestCard({ handed = false }: { handed?: boolean }) {
  const start = useStartRequest();
  const boot = useBoot();
  const [status, setStatus] = useState('');
  if (!start) return null;
  const prompt = boot.prompt ?? '';
  return (
    <section data-testid="start-request-card" data-waiting={start.waiting || undefined} className="mb-3.5">
      <p className="mb-1.5 mt-0 text-xs font-medium">{t(handed && start.waiting ? 'handedToHas' : 'startRequestLabel')}</p>
      <StartRequestText text={start.text} />
      {handed && start.waiting ? null : <p className="mb-0 mt-1.5 text-xs text-fg-muted">{t(start.waiting ? 'startRequestWaiting' : 'startRequestSent')}</p>}
      {start.waiting && prompt && !handed ? (
        <div className="mt-1.5 flex items-center gap-2">
          <Button size="md" data-testid="start-request-copy" icon={<Copy className="size-3.5" />} onClick={async () => setStatus(t((await copyText(prompt)) ? 'promptCopied' : 'promptNotCopied'))}>
            {t('startRequestCopy')}
          </Button>
          <span role="status" className="min-w-0 flex-1 text-xs text-fg-muted">
            {status}
          </span>
        </div>
      ) : null}
    </section>
  );
}
