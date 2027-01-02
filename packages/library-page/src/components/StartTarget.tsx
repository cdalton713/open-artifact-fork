/**
 * Who a start form hands the new artifact to: {@link useStartTarget} asks the host who can take it (`startTargets`,
 * store.ts) and holds the choice, {@link StartTargetPicker} shows it as a button with the menu of all of them, and for
 * an app that lists its models the model and effort beside it. What is offered, and which one the form opens on, is
 * start-target.ts's.
 *
 * The menu says for each group how much is left for the person to do there. It opens over the form, above its button,
 * and asks again who there is: sessions come and go while a form is filled in.
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { SessionModelsResult } from '@openartifactsai/protocol';
import { keepLastModel, lastModels, modelGroups, modelPick, offersAppDefault, type HandOverChoices, type ModelPick } from '../hand-over.ts';
import type { Translate } from '../i18n.ts';
import { Icon, ICON } from '../look.tsx';
import { HERE, pickTarget, readTarget, saveTarget, startTargets, startTo, type StartChoice, type StartTarget, type StartTargetGroup, type StartTo } from '../start-target.ts';
import { usePage } from '../store.ts';
import { since, useNow } from '../time.ts';
import { ITEMS, menuKeys } from './Menu.tsx';

/** What a form knows of who takes the work, and the person's choice. */
export interface StartTargetForm {
  /** The menu's groups; null while the computer is asked for the first time. */
  groups: StartTargetGroup[] | null;
  /** Who is picked; null while {@link groups} is, and once the one the person picked is gone. */
  target: StartTarget | null;
  /** The target used last, by id. */
  remembered: string | null;
  /** The picked app's models: null while it is asked, none for one that lists none. */
  models: SessionModelsResult | null;
  /** The model and effort a new session starts on. */
  on: ModelPick;
  /** It can be handed over: who and on what is on screen. */
  ready: boolean;
  pick(id: string): void;
  pickModel(next: Partial<ModelPick>): void;
  /** Asks again who there is. */
  refresh(): void;
  /** What the host is told; null while there is no one picked. */
  to(): StartTo | null;
  /** The choice, for the form of the installed type when one opens after this ({@link StartChoice}). */
  choice(): StartChoice | undefined;
  /** Keeps the choice for the next form. */
  keep(): void;
}

const NONE: HandOverChoices = { sessions: [], apps: [], links: [], recent: [], idle: [] };
const NO_MODELS: SessionModelsResult = { models: [] };

/** {@link StartTargetForm}, opened on `initial` when given; null on a host that only makes the artifact. */
export function useStartTarget(initial?: StartChoice | null): StartTargetForm | null {
  const host = usePage((s) => s.startTargets);
  const [choices, setChoices] = useState<HandOverChoices | null>(null);
  const again = initial?.again === true;
  const [chosen, setChosen] = useState(again ? '' : (initial?.target ?? ''));
  const [picked, setPicked] = useState<Record<string, ModelPick>>(initial?.models ?? {});
  const [lists, setLists] = useState<Record<string, SessionModelsResult>>({});
  const [asked, setAsked] = useState(0);
  const [remembered] = useState(() => (again ? initial.target : readTarget(host?.storage)));
  const [last] = useState(() => lastModels(host?.storage));
  const here = host?.here?.() === true;

  useEffect(() => {
    if (!host || here) return;
    let live = true;
    const had = (answer: HandOverChoices) => {
      if (!live) return;
      setChoices(answer);
      // The one the form opened on stays the one picked, however the list changes under it.
      setChosen((id) => id || (pickTarget(startTargets(answer), '', remembered)?.id ?? ''));
    };
    host.choices().then(had, () => had(NONE));
    return () => {
      live = false;
    };
  }, [host, here, asked, remembered]);

  const groups = here ? [] : choices && startTargets(choices);
  const target = here ? HERE : groups && pickTarget(groups, chosen, remembered);
  const app = target?.kind === 'app' ? target : null;
  const adapter = app?.models ? app.adapter : null;
  const listed = adapter !== null && adapter in lists;
  useEffect(() => {
    if (!host || adapter === null || listed) return;
    let live = true;
    const had = (list: SessionModelsResult) => live && setLists((all) => ({ ...all, [adapter]: list }));
    host.models(adapter).then(had, () => had(NO_MODELS));
    return () => {
      live = false;
    };
  }, [host, adapter, listed]);

  if (!host) return null;
  const models = adapter === null ? NO_MODELS : (lists[adapter] ?? null);
  const on = modelPick(models, app ? (picked[app.harness] ?? last[app.harness]) : undefined);
  return {
    groups,
    target,
    remembered,
    models,
    on,
    ready: target !== null && models !== null,
    pick: setChosen,
    pickModel: (next) => app && setPicked((all) => ({ ...all, [app.harness]: { ...on, ...next } })),
    refresh: () => setAsked((n) => n + 1),
    to: () => target && startTo(target, on),
    choice: () => (target && !here ? { target: target.id, models: picked } : undefined),
    keep() {
      if (!target) return;
      saveTarget(host.storage, target);
      if (app && models?.models.length) keepLastModel(host.storage, app.harness, on);
    },
  };
}

/** What a target is called, on the button and in the menu. */
export function targetName(target: StartTarget, t: Translate): string {
  switch (target.kind) {
    case 'session':
      return t('start.toSession', { name: target.name });
    case 'copy':
      return t('start.toCopy');
    case 'here':
      return t('start.toHere');
    default:
      return t('start.toNew', { app: target.label });
  }
}

/** What pressing the form's button does with the target picked, in one line; '' while the computer is asked. */
export function targetNote(form: StartTargetForm, t: Translate): string {
  const { groups, target } = form;
  if (!groups) return '';
  switch (target?.kind) {
    case undefined:
      return t('start.noteGone');
    case 'session':
      return t(target.running ? 'start.noteBusy' : 'start.noteAuto');
    case 'app':
      return t('start.noteAuto');
    case 'link':
      return t(target.pluginMissing ? 'start.noteNoPlugin' : 'start.noteLink', { app: target.label });
    case 'here':
      return t('start.noteHere');
    default:
      return t('start.noteCopy');
  }
}

/** A target's second line in the menu. */
function rowNote(target: StartTarget, t: Translate, now: number, last: boolean): string {
  const used = last ? t('start.toLast') : '';
  switch (target.kind) {
    case 'session': {
      if (target.running) return t('start.sessionBusy', { app: target.app });
      return target.seenAt ? t('start.sessionSeen', { app: target.app, time: since(target.seenAt, now, t) }) : t('start.sessionOpen', { app: target.app });
    }
    case 'app':
      return [used, target.models ? t('start.toModels') : ''].filter(Boolean).join(' · ');
    case 'link':
      return [used, target.pluginMissing ? t('start.toNoPlugin') : ''].filter(Boolean).join(' · ');
    default:
      return t('start.toCopyNote');
  }
}

const GROUP = { session: 'start.groupSession', app: 'start.groupApp', link: 'start.groupLink', copy: 'start.groupCopy' } as const;
const EFFORT = { session: 'start.effortNow', app: 'start.effortNow', link: 'start.effortSend', copy: 'start.effortPaste' } as const;
const ROW_ICON = { here: ICON.chat, session: ICON.chat, app: ICON.model, link: ICON.external, copy: ICON.copy } as const;

function TargetMenu({ form, groups, anchor, t, onClose }: { form: StartTargetForm; groups: StartTargetGroup[]; anchor: HTMLButtonElement; t: Translate; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const now = useNow();
  useEffect(() => {
    const menu = ref.current;
    (menu?.querySelector<HTMLElement>('[aria-checked=true]') ?? menu?.querySelector<HTMLElement>(ITEMS))?.focus({ preventScroll: true });
    menu?.querySelector('[aria-checked=true]')?.scrollIntoView({ block: 'nearest' });
  }, []);
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const at = event.target as Node;
      if (!ref.current?.contains(at) && !anchor.contains(at)) onClose();
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [anchor, onClose]);
  const close = () => {
    onClose();
    anchor.focus({ preventScroll: true });
  };
  return (
    <div
      ref={ref}
      className="oa-target-menu"
      role="menu"
      aria-label={t('start.to')}
      data-testid="start-target-menu"
      onKeyDown={(event) => {
        // Tab goes on from the button, as if the menu had not been there.
        if (event.key === 'Tab') close();
        else menuKeys(event, close);
      }}
    >
      {groups.map((group) => (
        <div key={group.kind} role="group" aria-labelledby={`${id}-${group.kind}`} data-group={group.kind}>
          <p id={`${id}-${group.kind}`} className="oa-target-group">
            <b>{t(GROUP[group.kind])}</b> <span>{t(EFFORT[group.kind])}</span>
          </p>
          {group.targets.map((target) => {
            const on = target.id === form.target?.id;
            const note = rowNote(target, t, now, target.id === form.remembered);
            return (
              <button
                key={target.id}
                type="button"
                className="oa-target-row"
                role="menuitemradio"
                aria-checked={on}
                data-target={target.id}
                data-testid="start-target-option"
                onClick={() => {
                  form.pick(target.id);
                  close();
                }}
              >
                <Icon d={ROW_ICON[target.kind]} />
                <span className="oa-target-text">
                  <span className="oa-target-name" dir="auto">
                    {targetName(target, t)}
                  </span>
                  {note && (
                    <span className="oa-target-about" dir="auto">
                      {note}
                    </span>
                  )}
                </span>
                {on && <Icon d={ICON.tick} />}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The model and effort of a new session, for an app that lists them. */
function TargetModels({ form, t, disabled }: { form: StartTargetForm; t: Translate; disabled: boolean }) {
  const { models, on, target } = form;
  if (target?.kind !== 'app' || !target.models || (models && !models.models.length)) return null;
  const groups = modelGroups(models);
  const efforts = models?.models.find((m) => m.id === on.model)?.efforts ?? [];
  return (
    <>
      <select className="oa-start-select oa-target-model" data-testid="start-model" aria-label={t('start.model')} title={t('start.model')} value={on.model} disabled={disabled || !models} onChange={(event) => form.pickModel({ model: event.target.value, effort: '' })}>
        {!models && <option value="">{t('start.modelsLoading')}</option>}
        {offersAppDefault(models) && <option value="">{t('start.modelDefault')}</option>}
        {groups.map(({ group, models: listed }) => {
          const options = listed.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ));
          return group && groups.length > 1 ? (
            <optgroup key={group} label={group}>
              {options}
            </optgroup>
          ) : (
            options
          );
        })}
      </select>
      {efforts.length > 0 && (
        <select className="oa-start-select oa-target-model" data-testid="start-effort" aria-label={t('start.effort')} title={t('start.effort')} value={on.effort} disabled={disabled} onChange={(event) => form.pickModel({ effort: event.target.value })}>
          {efforts.map((e) => (
            <option key={e.id} value={e.id}>
              {t('start.effortOption', { effort: e.label })}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

/** Who takes the work: its button, the menu it opens, and the model and effort of a new session. */
export function StartTargetPicker({ form, t, disabled }: { form: StartTargetForm; t: Translate; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { groups, target } = form;
  const name = target ? targetName(target, t) : t(groups ? 'start.toPick' : 'start.toFinding');
  return (
    <div className="oa-target">
      <span className="oa-target-label" id={`${id}-label`}>
        {t('start.to')}
      </span>
      <span className="oa-target-box">
        <button
          ref={button}
          type="button"
          className="oa-target-button"
          data-testid="start-target"
          data-target={target?.id}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-labelledby={`${id}-label ${id}-name`}
          disabled={disabled || !groups}
          onClick={() => {
            if (!open) form.refresh();
            setOpen(!open);
          }}
        >
          <span id={`${id}-name`} className="oa-target-name" dir="auto">
            {name}
          </span>
          <Icon d={ICON.caret} />
        </button>
        {open && groups && button.current && <TargetMenu form={form} groups={groups} anchor={button.current} t={t} onClose={() => setOpen(false)} />}
      </span>
      <TargetModels form={form} t={t} disabled={disabled} />
    </div>
  );
}
