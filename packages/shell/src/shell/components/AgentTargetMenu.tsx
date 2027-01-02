/**
 * The menu of who gets the person's comments, over the page beside the button they pressed there (`agent-target.ts`):
 * the session that has the artifact, the other sessions, and a new conversation in one of their apps; and the menu of
 * models for a new conversation.
 */

import { ExternalLink, MessagesSquare, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Menu, MenuChoiceItem, MenuGroup, MenuItem, MenuLabel, MenuRadioGroup } from '@openartifactsai/ui';
import { api } from '../../lib/api.ts';
import { ago } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { chooseTarget, closeTargetMenu, keptPick, ownerKeyOf, ownerNameOf, pickedModel, SESSIONS_SHOWN, targetChoices, useTargetMenu, type OpenTargetMenu, type TargetChoice } from '../agent-target.ts';
import { frameElement } from '../bridge.ts';
import { browserPlatform } from '../export-place.ts';
import { useOwner } from '../hooks.ts';
import { handOverChoices, modelGroups, offersAppDefault, opensAppsHere, type HandOverChoices } from '../model.ts';
import { useShell } from '../store.ts';

const icon = 'size-3.5';
const NOW = 'now';

/** A row's second line: the app and how the session is, or how much a new conversation leaves for the person to do. */
function about(choice: TargetChoice): string {
  switch (choice.kind) {
    case 'session':
      return choice.running ? t('targetSessionBusy', { app: choice.app }) : `${choice.app} · ${choice.seenAt ? ago(choice.seenAt) : t('statusIdle')}`;
    case 'app':
      return t('targetByItself');
    default:
      return t(choice.pluginMissing ? 'targetNeedsPlugin' : 'targetReturnOnce');
  }
}

function Sessions({ pick }: { pick: string | null }) {
  const owner = useOwner();
  const computer = useShell((state) => state.boot?.computer?.platform);
  const [choices, setChoices] = useState<HandOverChoices | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    api.harnesses().then(
      (info) => live && setChoices(handOverChoices(info, opensAppsHere(computer, browserPlatform(navigator.userAgent)))),
      () => live && setChoices(handOverChoices(null)),
    );
    return () => {
      live = false;
    };
  }, [computer]);
  const { sessions, fresh } = targetChoices(choices, ownerKeyOf(owner));
  const chosen = keptPick(pick)?.choice.id;
  // The one chosen is never among those counted.
  const cut = all || sessions.length <= SESSIONS_SHOWN + 1 ? sessions.length : Math.max(SESSIONS_SHOWN, sessions.findIndex((s) => s.id === chosen) + 1);
  const row = (choice: TargetChoice) => (
    <MenuChoiceItem
      key={choice.id}
      value={choice.id}
      note={about(choice)}
      icon={choice.kind === 'session' ? <MessagesSquare className={icon} /> : choice.kind === 'app' ? <Plus className={icon} /> : <ExternalLink className={icon} />}
      data={{ 'data-target': choice.id }}
    >
      {choice.kind === 'session' ? choice.name : choice.app}
    </MenuChoiceItem>
  );
  return (
    <MenuRadioGroup
      value={chosen ?? (owner ? NOW : '')}
      onValueChange={(id: string) => chooseTarget([...sessions, ...fresh].find((choice) => choice.id === id) ?? null)}
      label={t('targetChoose')}
    >
      {owner ? (
        <MenuGroup label={t('targetGroupNow')}>
          <MenuChoiceItem
            value={NOW}
            note={`${owner.harnessTitle ?? owner.harness} · ${t(owner.working || owner.status === 'running' ? 'targetBusyShort' : 'statusIdle')}`}
            icon={<MessagesSquare className={icon} />}
            data={{ 'data-target': NOW }}
          >
            {ownerNameOf(owner, choices)}
          </MenuChoiceItem>
        </MenuGroup>
      ) : null}
      {sessions.length ? (
        <MenuGroup label={t('targetGroupSessions')}>
          {sessions.slice(0, cut).map(row)}
          {cut < sessions.length ? (
            <MenuItem stays onSelect={() => setAll(true)} data={{ 'data-target': 'more' }}>
              <span className="text-fg-muted">{t('targetMore', { count: sessions.length - cut })}</span>
            </MenuItem>
          ) : null}
        </MenuGroup>
      ) : null}
      {fresh.length ? <MenuGroup label={t('targetGroupNew')}>{fresh.map(row)}</MenuGroup> : null}
      {!choices ? <MenuLabel>{t('targetFinding')}</MenuLabel> : sessions.length + fresh.length ? null : <MenuLabel>{t('targetNobody')}</MenuLabel>}
    </MenuRadioGroup>
  );
}

function Models({ pick }: { pick: string }) {
  const kept = keptPick(pick);
  const list = useTargetMenu((state) => (kept?.choice.kind === 'app' ? state.lists[kept.choice.adapter] : undefined));
  if (!kept) return null;
  if (!list) return <MenuLabel>{t('startModelsLoading')}</MenuLabel>;
  const on = pickedModel(kept, list);
  const groups = modelGroups(list);
  const efforts = list.models.find((m) => m.id === on.model)?.efforts ?? [];
  return (
    <>
      <MenuRadioGroup value={on.model} onValueChange={(model: string) => chooseTarget(kept.choice, { model, effort: '' })} label={t('startModel')}>
        {offersAppDefault(list) ? <MenuChoiceItem value="">{t('startModelDefault')}</MenuChoiceItem> : null}
        {groups.map(({ group, models }) => {
          const rows = models.map((m) => (
            <MenuChoiceItem key={m.id} value={m.id} data={{ 'data-model': m.id }}>
              {m.label}
            </MenuChoiceItem>
          ));
          return group && groups.length > 1 ? <MenuGroup key={group} label={group}>{rows}</MenuGroup> : rows;
        })}
      </MenuRadioGroup>
      {efforts.length ? (
        <MenuRadioGroup value={on.effort} onValueChange={(effort: string) => chooseTarget(kept.choice, { model: on.model, effort })} label={t('startEffort')}>
          <MenuGroup label={t('startEffort')}>
            {efforts.map((e) => (
              <MenuChoiceItem key={e.id} value={e.id} data={{ 'data-effort': e.id }}>
                {e.label}
              </MenuChoiceItem>
            ))}
          </MenuGroup>
        </MenuRadioGroup>
      ) : null}
    </>
  );
}

function OpenMenu({ menu }: { menu: OpenTargetMenu }) {
  // Where the button is on this window: it does not move while the menu holds the page.
  const [at] = useState(() => {
    const frame = frameElement()?.getBoundingClientRect();
    return { x: (frame?.left ?? 0) + menu.rect.x, y: (frame?.top ?? 0) + menu.rect.y, width: menu.rect.width, height: menu.rect.height };
  });
  // Back to the page, whose own code puts the focus in the comment.
  useEffect(() => () => frameElement()?.focus({ preventScroll: true }), []);
  return (
    <Menu
      open
      at={at}
      finalFocus={false}
      onOpenChange={(open) => {
        // A row's own answer comes first; this is Escape, Tab or a press outside.
        if (!open) queueMicrotask(() => useTargetMenu.getState().menu === menu && closeTargetMenu());
      }}
      trigger={<button type="button" tabIndex={-1} aria-hidden className="sr-only" />}
    >
      <div data-testid={menu.op === 'models' ? 'agent-target-models' : 'agent-target-menu'} className="max-h-[min(26rem,var(--available-height))] w-[19rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain">
        {menu.op === 'models' && menu.pick ? <Models pick={menu.pick} /> : <Sessions pick={menu.pick} />}
      </div>
    </Menu>
  );
}

export function AgentTargetMenu() {
  const menu = useTargetMenu((state) => state.menu);
  return menu ? <OpenMenu key={menu.id} menu={menu} /> : null;
}
