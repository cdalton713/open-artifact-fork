/**
 * The two dialogs about a page's devices (`device-shell.ts`): the question ("Let this artifact use your camera?") and
 * the Permissions panel, where the person changes what they decided.
 *
 * The question opens on a page's call, maybe under a press meant for the page: "Decline" takes the focus, "Allow" works
 * only half a second after it shows, and only its own buttons or Escape close it (Escape: not answered).
 */

import type { DeviceConsentUnit } from '@openartifactsai/protocol';
import { Button, Dialog, SwitchInput } from '@openartifactsai/ui';
import { useEffect, useRef, useState } from 'react';
import { locale, t, type MessageKey } from '../../lib/i18n.ts';
import { useDialogFocus } from '../page-inert.ts';
import { useShell, type DevicePanelView, type DeviceQuestion } from '../store.ts';

/** How long after the question shows "Allow" starts to work. */
const ARM_MS = 500;

const NAMES: Record<DeviceConsentUnit, { inQuestion: MessageKey; label: MessageKey }> = {
  camera: { inQuestion: 'deviceCamera', label: 'deviceCameraLabel' },
  microphone: { inQuestion: 'deviceMicrophone', label: 'deviceMicrophoneLabel' },
  geolocation: { inQuestion: 'deviceLocation', label: 'deviceLocationLabel' },
  motion: { inQuestion: 'deviceMotion', label: 'deviceMotionLabel' },
  midi: { inQuestion: 'deviceMidi', label: 'deviceMidiLabel' },
};

/** What the question says allowing does, past using the device. */
export function askBody(units: readonly DeviceConsentUnit[]): string {
  const speech = units.includes('microphone');
  const midi = units.includes('midi');
  const reload: MessageKey = speech && midi ? 'deviceAllowSpeechMidi' : speech ? 'deviceAllowSpeech' : midi ? 'deviceAllowMidi' : 'deviceAllowReload';
  return `${t('deviceCaptures')} ${t(reload)}`;
}

export function askTitle(units: readonly DeviceConsentUnit[]): string {
  // On its own, the motion sensors are said to be the device's.
  if (units.length === 1 && units[0] === 'motion') return t('deviceAskMotion');
  return t('deviceAsk', { devices: new Intl.ListFormat(locale, { type: 'conjunction' }).format(units.map((unit) => t(NAMES[unit].inQuestion))) });
}

/** Both dialogs, mounted once in the Shell. */
export function DevicePermissions() {
  return (
    <>
      <Question />
      <Panel />
    </>
  );
}

function Question() {
  const current = useShell((state) => state.deviceQuestion);
  // Drawn while the dialog closes, so its words do not vanish before it has faded.
  const [drawn, setDrawn] = useState<DeviceQuestion | null>(current);
  if (current && current !== drawn) setDrawn(current);
  const question = current ?? drawn;
  const [armed, setArmed] = useState<DeviceQuestion | null>(null);
  const declineRef = useRef<HTMLButtonElement | null>(null);
  useDialogFocus(!!current);
  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(() => setArmed(current), ARM_MS);
    return () => clearTimeout(timer);
  }, [current]);
  if (!question) return null;
  return (
    <Dialog
      open={!!current}
      keepOnOutsideClick
      onOpenChange={(next) => {
        if (!next) question.answer('dismiss');
      }}
      onOpenChangeComplete={(next) => {
        if (!next) setDrawn(null);
      }}
      initialFocus={declineRef}
      title={askTitle(question.units)}
      description={askBody(question.units)}
      footer={
        <>
          <Button ref={declineRef} size="lg" data-device-deny="" onClick={() => question.answer('deny')}>
            {t('deviceDecline')}
          </Button>
          <Button size="lg" variant="primary" disabled={armed !== question} data-device-allow="" onClick={() => question.answer('allow')}>
            {t('deviceAllow')}
          </Button>
        </>
      }
    >
      <span data-device-ask={question.units.join(' ')} hidden />
    </Dialog>
  );
}

function Panel() {
  const current = useShell((state) => state.devicePanel);
  const [drawn, setDrawn] = useState<DevicePanelView | null>(current);
  if (current && current !== drawn) setDrawn(current);
  const panel = current ?? drawn;
  useDialogFocus(!!current);
  if (!panel) return null;
  return (
    <Dialog
      open={!!current}
      onOpenChange={(next) => {
        if (!next) panel.close();
      }}
      onOpenChangeComplete={(next) => {
        if (!next) setDrawn(null);
      }}
      title={t('permissions')}
      description={panel.visit ? `${t('deviceCaptures')} ${t('permissionsReload')}` : t('permissionsReload')}
      footer={
        <>
          {panel.models ? (
            <Button
              size="lg"
              className="mr-auto"
              data-device-models=""
              onClick={() => {
                panel.close();
                useShell.getState().setUsagePanelOpen(true);
              }}
            >
              {t('permissionsModels')}
            </Button>
          ) : null}
          <Button size="lg" variant="primary" data-device-done="" onClick={() => panel.close()}>
            {t('permissionsDone')}
          </Button>
        </>
      }
    >
      <ul data-device-panel="" className="m-0 flex list-none flex-col p-0">
        {panel.rows.map((row) => (
          <li key={row.unit} data-device-row={row.unit} className="flex min-h-9 items-center justify-between gap-3 text-[13px]">
            <span>
              {t(NAMES[row.unit].label)}
              {row.unit === 'midi' ? <span data-device-note="" className="block text-xs text-fg-muted">{t('deviceMidiNote')}</span> : null}
            </span>
            <SwitchInput checked={row.on} aria-label={t(NAMES[row.unit].label)} onChange={(on) => panel.toggle(row.unit, on)} />
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
