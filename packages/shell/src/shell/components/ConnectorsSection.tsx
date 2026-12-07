/**
 * The Connectors section of the AI models panel: each connector this artifact may use or has called, with its call
 * counts (no arguments, no results) and "Stop allowing". Drawn only when there is something to show.
 */

import { Button } from '@openartifactsai/ui';
import { useEffect, useState } from 'react';
import { locale } from '../../lib/i18n.ts';
import { useBoot } from '../store.ts';
import { connectorsSeen, connectorsServed, loadConnectorRows, mt, onMcpEvents, revokeConnector, type ConnectorRow } from '../mcp-connectors.ts';

/**
 * Whether the models panel is named for connectors too: the boot says the artifact has them, or a connector question or
 * call of it came since.
 */
export function useHasConnectors(artifactId: string, fromBoot: boolean | undefined): boolean {
  const [seen, setSeen] = useState(false);
  const served = connectorsServed(useBoot());
  useEffect(() => {
    if (fromBoot || !served) return;
    return onMcpEvents((event) => {
      if (connectorsSeen(event, artifactId)) setSeen(true);
    });
  }, [artifactId, fromBoot, served]);
  return served && (!!fromBoot || seen);
}

export function ConnectorsSection({ artifactId, open }: { artifactId: string; open: boolean }) {
  const [rows, setRows] = useState<ConnectorRow[] | null>(null);
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');
  const served = connectorsServed(useBoot());

  useEffect(() => {
    if (!open || !served) return;
    let stale = false;
    const load = (): void => {
      void loadConnectorRows(artifactId).then((next) => {
        if (!stale) setRows(next);
      });
    };
    load();
    const stop = onMcpEvents((event) => {
      if (event.artifactId === artifactId && event.type !== 'mcp/ask') load();
    });
    return () => {
      stale = true;
      stop();
    };
  }, [artifactId, open, served]);

  if (!served || !rows?.length) return null;
  const number = new Intl.NumberFormat(locale);

  const revoke = async (server: string): Promise<void> => {
    if (busy) return;
    setBusy(server);
    setSaid('');
    setError('');
    const problem = await revokeConnector(artifactId, server);
    setBusy('');
    if (problem) return setError(problem);
    setSaid(mt('revoked', { server }));
    setRows((list) => list?.map((r) => (r.server === server ? { ...r, grant: null, always: [] } : r)) ?? null);
  };

  return (
    <section data-shell-connectors="">
      <h3 className="mb-1.5 mt-4 text-xs font-semibold text-fg-muted">{mt('section')}</h3>
      <ul className="m-0 list-none divide-y divide-line rounded-lg border border-line p-0">
        {rows.map((row) => (
          <li key={row.server} data-connector={row.server} data-connector-allowed={row.grant ? '' : undefined} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-mono text-xs">{row.server}</span>
                <span className={row.grant ? 'text-xs text-success' : 'text-xs text-fg-muted'}>{mt(row.grant ? 'allowed' : 'notAllowed')}</span>
              </div>
              <div className="text-xs tabular-nums text-fg-muted">
                <span data-connector-calls={row.calls}>{mt(row.calls === 1 ? 'call' : 'calls', { calls: number.format(row.calls) })}</span>
                {row.errors ? <span data-connector-errors={row.errors}> · {mt('errors', { errors: number.format(row.errors) })}</span> : null}
                {row.always.length ? <span> · {mt('always', { tools: row.always.join(', ') })}</span> : null}
              </div>
            </div>
            {row.grant ? (
              <Button disabled={!!busy} data-connector-revoke={row.server} onClick={() => void revoke(row.server)}>
                {mt('revoke')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {said ? <p role="status" className="mb-0 mt-2 text-xs text-success">{said}</p> : null}
      {error ? <p role="alert" className="mb-0 mt-2 text-xs text-danger">{error}</p> : null}
    </section>
  );
}
