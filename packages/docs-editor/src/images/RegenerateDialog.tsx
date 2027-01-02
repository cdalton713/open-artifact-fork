/** "Regenerate image": the prompt a generated picture was made with, to edit or keep, then made again. */
import { Button, Dialog, isComposingKey } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { type ReactNode, useEffect, useState } from 'react';
import { agentName } from '../comments/store.ts';
import { findTarget } from './actions.ts';
import { heldOffline } from '../offline/held.ts';
import { regenerate, useRegenerate } from './regenerate.ts';

export function RegenerateDialog(): ReactNode {
  const open = useRegenerate(state => state.open);
  const busy = useRegenerate(state => state.busy);
  const [prompt, setPrompt] = useState('');
  useEffect(() => setPrompt(open?.offer.provenance.request.prompt ?? ''), [open]);

  const close = () => {
    if (useRegenerate.getState().busy) return;
    const target = useRegenerate.getState().open?.target;
    useRegenerate.setState({ open: null });
    if (target) findTarget(target)?.view.focus();
  };
  const go = async () => {
    if (!open || busy || !prompt.trim() || heldOffline()) return;
    useRegenerate.setState({ busy: true });
    const done = await regenerate(open.target, open.offer, prompt);
    useRegenerate.setState({ busy: false, ...(done ? { open: null } : {}) });
  };
  const toAgent = open?.offer.route === 'agent';
  const source = open?.offer.provenance.source ?? '';
  const now = open?.offer.now;
  const agent = agentName();
  // Who makes it this time: the agent's own tool, or the person's image source now (named, the more so when it is not
  // the one that made it).
  const description = toAgent
    ? uiFormat`${agent} makes it again with the tool that made it (${source}).`
    : now && !now.same
      ? uiFormat`Made with ${source}; your image source is now ${now.label}, which makes the new picture in this one’s place.`
      : uiFormat`${now?.label ?? source} makes it again, and the new picture takes this one’s place.`;

  return (
    <Dialog
      open={!!open}
      onOpenChange={next => (next ? undefined : close())}
      title={uiText('Regenerate image')}
      description={description}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            {uiText('Cancel')}
          </Button>
          <Button variant="primary" data-regenerate-go={open?.offer.route} disabled={busy || !prompt.trim()} onClick={() => void go()}>
            {busy ? uiText('Making the picture…') : toAgent ? uiFormat`Send to ${agent}` : uiText('Regenerate')}
          </Button>
        </>
      }
    >
      <textarea
        autoFocus
        data-regenerate-prompt=""
        aria-label={uiText('Prompt')}
        rows={4}
        maxLength={8000}
        disabled={busy}
        className="block min-h-24 w-full resize-y rounded-control border border-line bg-surface-2 px-2 py-1.5 text-[13px] text-fg outline-none focus:border-accent focus:bg-surface"
        value={prompt}
        onChange={event => setPrompt(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isComposingKey(event.nativeEvent)) {
            event.preventDefault();
            void go();
          }
        }}
      />
    </Dialog>
  );
}
