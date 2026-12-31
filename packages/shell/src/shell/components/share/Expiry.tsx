/**
 * "Link expires" of a snapshot: one folded line that says what holds now, and under it common lengths of time (Never,
 * 1 hour, 1 day, 7 days, 30 days) and Custom, any whole number of hours or days. In the confirmation before a first
 * share ({@link ExpiryPick}) the pick goes with Share; on the card's settings page ({@link ExpirySetting}) it is counted
 * from the moment it is picked, and replaces what was set before. Drawn only where the site ends links by themselves
 * (`caps.snapshot.expires`).
 */

import { SHARE_EXPIRY_MAX, shareLapsed, type ShareExpiryUnit } from '@openartifactsai/protocol';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { NumberInput, Segmented } from '@openartifactsai/ui';
import { t } from '../../../lib/i18n.ts';
import { EXPIRY_DRAFT, draftSeconds, durationWords, endsAtText, expiryPresets, timeText, type ExpiryDraft } from '../../../lib/share-expiry.ts';
import { setShareSetting } from '../../share-actions.ts';
import { PanelButton, said } from './parts.tsx';

/** The line that folds the choices away: the setting's name and `shown`, what holds now. */
function ExpiryFold({ shown, open, onToggle, children }: { shown: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const bodyId = useId();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        data-share-expiry-toggle=""
        className="flex min-h-9 w-full items-center gap-1.5 rounded-lg text-left outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent"
        onClick={onToggle}
      >
        <Chevron className="size-4 shrink-0 text-fg-muted" />
        <span className="min-w-0 truncate">
          {t('wsExpires')}
          <span data-share-expiry-shown="" className="text-fg-muted">
            {' · '}
            {shown}
          </span>
        </span>
      </button>
      {open ? (
        <div id={bodyId} className="flex flex-col gap-2 pb-1 pl-[22px]">
          {children}
        </div>
      ) : null}
    </>
  );
}

/** The choices, side by side. `picked`: the pressed one (`null` never, `custom`, seconds, or none of them). */
function ExpiryChoices({ picked, max, disabled, onPick, onCustom }: {
  picked: number | null | 'custom' | undefined;
  max: number;
  disabled?: boolean;
  onPick: (seconds: number | null) => void;
  onCustom: () => void;
}) {
  const choices = [
    { key: 'never', label: t('wsExpiresNever'), on: picked === null, run: () => onPick(null) },
    ...expiryPresets(max).map((seconds) => ({ key: String(seconds), label: said(durationWords(seconds)), on: picked === seconds, run: () => onPick(seconds) })),
    { key: 'custom', label: t('wsExpiresCustom'), on: picked === 'custom', run: onCustom },
  ];
  return (
    <div role="group" aria-label={t('wsExpires')} className="flex flex-wrap gap-1.5">
      {choices.map((choice) => (
        <PanelButton
          key={choice.key}
          type="button"
          size="sm"
          variant="soft"
          className={choice.on ? 'text-accent! ring-1 ring-inset ring-accent' : undefined}
          disabled={disabled}
          aria-pressed={choice.on}
          data-share-expiry-choice={choice.key}
          onClick={choice.run}
        >
          {choice.label}
        </PanelButton>
      ))}
    </div>
  );
}

/** The custom length of time: a number, and hours or days. `children`: what takes it (Set), beside it. */
function CustomExpiry({ draft, max, disabled, onDraft, onEnter, children }: {
  draft: ExpiryDraft;
  max: number;
  disabled?: boolean;
  onDraft: (draft: ExpiryDraft) => void;
  onEnter?: () => void;
  children?: ReactNode;
}) {
  const noteId = useId();
  const seconds = draftSeconds(draft, max);
  return (
    <div
      data-share-expiry-custom=""
      className="flex flex-wrap items-center gap-2"
      // Enter takes the number typed here; in the confirmation it does not share.
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        onEnter?.();
      }}
    >
      <span data-share-expiry-amount="" className="w-20">
        <NumberInput
          value={draft.amount}
          min={0}
          // The field's own notices are in English only; what is wrong with a number is said below.
          onLimit={() => {}}
          aria-label={t('wsExpiresAmount')}
          onChange={(amount) => onDraft({ ...draft, amount })}
          onCommit={(amount) => onDraft({ ...draft, amount })}
        />
      </span>
      <Segmented<ShareExpiryUnit>
        value={draft.unit}
        aria-label={t('wsExpiresUnit')}
        className="w-32"
        options={[
          { value: 'hours', label: t('wsExpiresUnitHours'), disabled },
          { value: 'days', label: t('wsExpiresUnitDays'), disabled },
        ]}
        onChange={(unit) => onDraft({ ...draft, unit })}
      />
      {children}
      {seconds === null ? (
        <span id={noteId} role="alert" data-share-expiry-problem="" className="basis-full text-note text-danger">
          {t('wsExpiresRange', { max: said(durationWords(max)) })}
        </span>
      ) : null}
    </div>
  );
}

/** What a first share is given: seconds, `null` (never), or `undefined` while a custom length of time is not one. */
export type ExpiryPicked = number | null | undefined;

/** In the confirmation before a first share. `max`: the site's longest, in seconds. */
export function ExpiryPick({ max = SHARE_EXPIRY_MAX, onChange }: { max?: number | undefined; onChange: (picked: ExpiryPicked) => void }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const [draft, setDraft] = useState<ExpiryDraft | null>(null);
  const seconds = draft ? draftSeconds(draft, max) : picked;
  const change = (next: ExpiryDraft): void => {
    setDraft(next);
    onChange(draftSeconds(next, max) ?? undefined);
  };
  return (
    <div data-share-expiry={draft ? 'custom' : (picked ?? 'never')} className="mt-1 text-note">
      <ExpiryFold
        shown={seconds !== null ? said(durationWords(seconds)) : draft ? t('wsExpiresCustom') : t('wsExpiresNever')}
        open={open}
        // A custom time that is not one yet keeps Share off: it does not fold, so what is wrong stays in sight.
        onToggle={() => setOpen(!open || (draft !== null && seconds === null))}
      >
        <ExpiryChoices
          picked={draft ? 'custom' : picked}
          max={max}
          onPick={(next) => {
            setDraft(null);
            setPicked(next);
            onChange(next);
          }}
          onCustom={() => change(draft ?? startDraft(max))}
        />
        {draft ? <CustomExpiry draft={draft} max={max} onDraft={change} /> : null}
        {seconds !== null ? (
          <div data-share-expiry-note="" className="text-fg-muted">
            {t('wsExpiresAt', { when: endsAtText(seconds) })} {t('wsExpiresNote')}
          </div>
        ) : null}
      </ExpiryFold>
    </div>
  );
}

/** On a shared snapshot's settings page. `expiresAt`: when it ends now (absent: it does not). */
export function ExpirySetting({ site, expiresAt, max = SHARE_EXPIRY_MAX, disabled }: { site: string; expiresAt?: string | undefined; max?: number | undefined; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ExpiryDraft | null>(null);
  const seconds = draft ? draftSeconds(draft, max) : null;
  const send = (expires_in: number | null): void => {
    void setShareSetting(site, { expires_in }).then((done) => {
      if (done) setDraft(null);
    });
  };
  const set = (): void => {
    if (seconds !== null && !disabled) send(seconds);
  };
  return (
    <div data-share-setting="expires" data-share-expires={expiresAt ?? 'never'} className="py-0.5">
      <ExpiryFold
        shown={!expiresAt ? t('wsExpiresNever') : shareLapsed(expiresAt) ? t('wsExpiresOver') : timeText(expiresAt)}
        open={open}
        onToggle={() => {
          // Folded with a custom time not set: it is let go, as the line says what holds.
          if (open) setDraft(null);
          setOpen(!open);
        }}
      >
        <ExpiryChoices picked={draft ? 'custom' : expiresAt ? undefined : null} max={max} disabled={disabled} onPick={send} onCustom={() => setDraft(draft ?? startDraft(max))} />
        {draft ? (
          <CustomExpiry draft={draft} max={max} disabled={disabled} onDraft={setDraft} onEnter={set}>
            <PanelButton size="sm" variant="soft" disabled={disabled || seconds === null} data-share-expiry-set="" onClick={set}>
              {t('wsExpiresSet')}
            </PanelButton>
          </CustomExpiry>
        ) : null}
        {seconds !== null || expiresAt ? (
          <div data-share-expiry-note="" className="text-note text-fg-muted">
            {seconds !== null ? `${t('wsExpiresAt', { when: endsAtText(seconds) })} ` : null}
            {t('wsExpiresNote')}
          </div>
        ) : null}
      </ExpiryFold>
    </div>
  );
}

/** What Custom starts from, on a site that may take less. */
function startDraft(max: number): ExpiryDraft {
  return draftSeconds(EXPIRY_DRAFT, max) === null ? { amount: 1, unit: 'hours' } : EXPIRY_DRAFT;
}
