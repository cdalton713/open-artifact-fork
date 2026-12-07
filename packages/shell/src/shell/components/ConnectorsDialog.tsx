/**
 * The connector questions of this artifact's pages (`mcp/ask`), one at a time, oldest first. Without `confirm`: may
 * the page use the connector (it names the connector and the tools the page declares). With `confirm`: may this call
 * run with these arguments, once, always for this tool, or for every declared tool. Escape or a press outside closes
 * it without an answer: the call fails, and the page may ask again.
 */

import type { McpAskEvent } from '@openartifactsai/protocol';
import { Button, Dialog } from '@openartifactsai/ui';
import { Plug, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { REMEMBER_LABELS, answerMcp, argumentsSummary, argumentsText, connectorsServed, mt, nextAsks, onMcpEvents, pendingMcpAsks, type McpAnswer } from '../mcp-connectors.ts';
import { useDialogFocus } from '../page-inert.ts';
import { useBoot } from '../store.ts';

export function ConnectorsDialog() {
  const boot = useBoot();
  const [asks, setAsks] = useState<McpAskEvent[]>([]);
  const [busy, setBusy] = useState(false);
  // "Don't allow" takes the focus as the dialog opens: a stray Enter never approves a call, nor closes the question
  // without an answer.
  const denyRef = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState('');
  const current = asks[0] ?? null;
  // The ask stays drawn while the dialog fades out.
  const [drawn, setDrawn] = useState<McpAskEvent | null>(null);
  if (current && current !== drawn) setDrawn(current);
  const ask = current ?? drawn;

  const served = connectorsServed(boot);
  useEffect(() => {
    if (!served) return;
    let stale = false;
    const stop = onMcpEvents((event) => setAsks((list) => nextAsks(list, event, boot.id)));
    void pendingMcpAsks(boot.id).then((open) => {
      if (stale) return;
      setAsks((list) => open.reduce((acc, a) => nextAsks(acc, a, boot.id), list));
    });
    return () => {
      stale = true;
      stop();
    };
  }, [boot.id, served]);

  useDialogFocus(!!current);
  if (!ask) return null;

  const answer = async (choice: McpAnswer): Promise<void> => {
    if (busy || !current) return;
    setBusy(true);
    setError('');
    const problem = await answerMcp(current, choice);
    setBusy(false);
    if (problem) return setError(problem);
    setAsks((list) => list.filter((a) => a.ask !== current.ask));
  };

  const title = ask.title || boot.title;
  const confirm = ask.confirm;
  return (
    <Dialog
      open={!!current}
      onOpenChange={(open) => {
        if (!open) void answer({ allow: false, dismissed: true });
      }}
      initialFocus={denyRef}
      className="flex max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] flex-col"
      title={
        <span className="flex items-center gap-2">
          <Plug className="size-4 shrink-0 text-accent" />
          <span className="min-w-0 break-words">{confirm ? mt('confirmTitle', { title, tool: confirm.tool }) : mt('connectTitle', { title, server: ask.server })}</span>
        </span>
      }
      description={confirm ? mt('confirmBody', { server: ask.server }) : mt('connectBody', { server: ask.server })}
      footer={
        confirm ? (
          <div className="flex w-full flex-wrap justify-end gap-2">
            <Button ref={denyRef} size="lg" disabled={busy} data-mcp-deny="" onClick={() => void answer({ allow: false })}>
              {mt('deny')}
            </Button>
            {[...REMEMBER_LABELS].reverse().map(([remember, key]) => (
              <Button key={remember} size="lg" variant={remember === 'once' ? 'primary' : 'secondary'} disabled={busy} data-mcp-remember={remember} onClick={() => void answer({ allow: true, remember })}>
                {mt(key)}
              </Button>
            ))}
          </div>
        ) : (
          <>
            <Button ref={denyRef} size="lg" disabled={busy} data-mcp-deny="" onClick={() => void answer({ allow: false })}>
              {mt('deny')}
            </Button>
            <Button size="lg" variant="primary" disabled={busy} data-mcp-allow="" onClick={() => void answer({ allow: true })}>
              {mt('allow')}
            </Button>
          </>
        )
      }
    >
      <div data-mcp-ask={ask.ask} data-mcp-server={ask.server} data-mcp-kind={confirm ? 'confirm' : 'connect'} className="-m-1 min-h-0 flex-1 overflow-y-auto p-1 text-[13px]">
        {confirm ? (
          <>
            <div className="mb-1 font-mono text-xs text-fg-muted">
              {ask.server} · <span className="text-fg">{confirm.tool}</span>
            </div>
            <div data-mcp-arguments-size="" className="mb-1 text-xs text-fg-muted">
              {argumentsSummary(confirm.input)}
            </div>
            {/* The whole arguments (the daemon asks about none larger than it shows): they scroll, never cut short. */}
            <pre
              data-mcp-arguments=""
              tabIndex={0}
              className="m-0 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-2 p-2 font-mono text-xs"
            >
              {argumentsText(confirm.input)}
            </pre>
            {confirm.destructive ? (
              <p className="mb-0 mt-2 flex items-start gap-1.5 text-xs text-danger">
                <TriangleAlert className="mt-px size-3.5 shrink-0" />
                <span>{mt('confirmDestructive')}</span>
              </p>
            ) : null}
          </>
        ) : (
          <ul data-mcp-tools="" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
            {ask.tools.map((tool) => (
              <li key={tool} className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-xs">
                {tool}
              </li>
            ))}
          </ul>
        )}
        {ask.host ? (
          <p data-mcp-lender={ask.lender ?? ''} className="mb-0 mt-2 text-xs text-fg-muted">
            {ask.lender ? mt('connectHostBy', { lender: ask.lender }) : mt('connectHost')}
          </p>
        ) : null}
        {ask.typeNotice ? <p className="mb-0 mt-2 text-xs text-fg-muted">{ask.typeNotice}</p> : null}
        {error ? (
          <p role="alert" className="mb-0 mt-2 text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
