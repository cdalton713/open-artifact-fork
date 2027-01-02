/**
 * A page's `permissions.request("sample")` and `permissions.manage()`, which its inner shell hands this Shell
 * (`sample_permission`): `manage` opens the AI models panel; `request` asks the person with the consent dialog a call
 * would open, without a model call, and records the answer as the dialog does (a tier with the source chosen).
 */

import type { GrantAskEvent, SamplePermissionState } from '@openartifactsai/protocol';
import { errorText } from '../lib/api.ts';
import { models as modelRoutes, modelsServed } from '../lib/models-backend.ts';
import { t } from '../lib/i18n.ts';
import { isRequestAsk, requestAskOf, requestRecordOf, requestStateOf, type GrantAnswer } from './grant.ts';
import { useShell } from './store.ts';
import { loadUsage, loadUsagePanel } from './usage-actions.ts';

/** The request asks shown now, by ask id: what answers the page. */
const waiting = new Map<string, (state: SamplePermissionState | null) => void>();

/**
 * Whether this Shell can ask about models: a local Shell (the daemon's; not a type server's, not a cloud host's), or a
 * site's whose `sample` the viewer's key answers (this browser's, `lib/models-backend.ts`).
 */
function local(): boolean {
  const boot = useShell.getState().boot;
  return modelsServed(boot);
}

/** One `sample_permission` from the page's inner shell; `reply` answers it (`sample_permission_r`). */
export async function onSamplePermission(op: unknown, id: unknown, reply: (state: SamplePermissionState | null) => void): Promise<void> {
  const store = useShell.getState();
  const boot = store.boot;
  if (typeof id !== 'string' || !id || id.length > 200 || !boot) return;
  if (op === 'manage') {
    store.setUsagePanelOpen(true);
    return reply(null);
  }
  if (op !== 'request' || !local()) return reply(null);
  try {
    const [grants, models] = await Promise.all([modelRoutes.grantsList(boot.id), modelRoutes.modelsList()]);
    const effective = grants.effective?.artifactId === boot.id ? grants.effective : null;
    if (effective?.state === 'granted') return reply('granted');
    if (effective?.state === 'denied') return reply('denied');
    // What a call's dialog would say: the page declares images (as its record says), or allowed them before.
    const images = grants.imagesDeclared === true || (effective?.state === 'none' && effective.reask === 'images');
    const webSearch = grants.webSearchDeclared === true;
    const ask: GrantAskEvent = requestAskOf(id, { id: boot.id, title: boot.title }, models, images, webSearch);
    waiting.set(ask.ask, reply);
    useShell.getState().addGrantAsk(ask);
  } catch {
    reply(null);
  }
}

/**
 * The person answered a request ask in the dialog: allowed, the tier is recorded with the source (`grants.revoke` with
 * `provider`); not allowed or closed, nothing is recorded. Resolves an error to show in the dialog, or `null`.
 */
export async function answerRequestAsk(ask: GrantAskEvent, answer: GrantAnswer): Promise<string | null> {
  const boot = useShell.getState().boot;
  if (!boot || !isRequestAsk(ask)) return null;
  const record = requestRecordOf(answer, { artifactId: boot.id, typeId: boot.type }, ask.images, ask.webSearch);
  if (record) {
    try {
      await modelRoutes.grantsRevoke(record);
    } catch (error) {
      return t('grantCouldNotAnswer', { error: errorText(error) });
    }
    void loadUsage();
    if (useShell.getState().usagePanelOpen) void loadUsagePanel();
  }
  useShell.getState().removeGrantAsks([ask.ask]);
  const reply = waiting.get(ask.ask);
  waiting.delete(ask.ask);
  reply?.(requestStateOf(answer));
  return null;
}
