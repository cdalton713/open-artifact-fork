/**
 * Following the agent's work on the board: binds the shared follower
 * (`createFollower`) to the agent's status, edits arriving from elsewhere,
 * the camera and the person's input. `useFollowAgent` is what the banner
 * (`ui/FollowAgentBanner.tsx`) renders.
 *
 * - Any press, wheel, pinch or drop, and any key but a modifier, is the
 *   person taking over and stops following; presses and keys on the banner
 *   itself do not.
 * - Escape stops following while it is on (outside a text field, with no
 *   dialog or menu open) and does nothing else then.
 * - Nothing is framed or counted while the person follows someone or asks
 *   everyone to follow them; writing a comment stops following.
 * - Screen readers hear when following starts and stops, and what new work
 *   lies out of view (at most every few seconds).
 */

import { useSyncExternalStore } from 'react';
import { createFollower, IDLE_FOLLOW, type Follower, type FollowState } from '@openartifactsai/editor-kit';
import { useComments } from '../collab/comments.ts';
import { followBoxes, fromFollowCamera, FOLLOW_AGENT_ANNOUNCEMENTS, followScreen, isArrowKey, toFollowCamera } from '../lib/follow-agent.ts';
import { MIN_ZOOM } from '../lib/camera.ts';
import { onRemoteChange, useBoard } from '../state/board.ts';
import { useCamera } from '../state/camera.ts';
import { currentMeasures } from '../state/measures.ts';
import { usePresence } from '../state/presence.ts';
import { useAgent } from './agent.ts';
import { announce } from './announce.ts';
import { isTypingTarget } from './keyboard.ts';
import { glideCamera, stopCameraGlide } from './viewport.ts';

/** Marks the banner: presses and keys on it never stop following. */
export const FOLLOW_AGENT_ATTRIBUTE = 'data-wb-follow-agent';

/** Out-of-view counts are said at most this often, ms. */
const SAY_UNSEEN_EVERY_MS = 3000;

/** Input that is the person taking over. */
const INTERRUPTS = ['pointerdown', 'wheel', 'gesturestart', 'drop'] as const;

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock']);

let follower: Follower | null = null;
/** Banner subscribers; they outlive the follower, which starts once the board is shown. */
const listeners = new Set<() => void>();

const onBanner = (target: EventTarget | null): boolean => target instanceof Element && target.closest(`[${FOLLOW_AGENT_ATTRIBUTE}]`) !== null;

const hasOpenOverlay = (): boolean =>
  document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open], [role="menu"][data-open], [role="listbox"][data-open]') !== null;

/** Somebody else drives the camera: the person follows someone, or asks everyone to follow them. */
const withPerson = (): boolean => {
  const presence = usePresence.getState();
  return presence.following !== null || presence.leading;
};

/** Starts following the agent's work; returns a function that stops. */
export function startFollowAgent(): () => void {
  if (follower) return () => undefined;
  const insets = () => useCamera.getState().insets;
  const instance = createFollower({
    now: () => performance.now(),
    after(ms, run) {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    boxes: () => {
      const { board, byId } = useBoard.getState();
      return followBoxes(board.content.elements, byId, currentMeasures());
    },
    minor: isArrowKey,
    held: withPerson,
    screen: () => {
      const { width, height } = useCamera.getState();
      return followScreen(width, height, insets());
    },
    camera: () => toFollowCamera(useCamera.getState().camera, insets()),
    go: (camera) => glideCamera(fromFollowCamera(camera, insets())),
    halt: stopCameraGlide,
    minZoom: MIN_ZOOM,
  });
  follower = instance;

  // What screen readers hear.
  let said = IDLE_FOLLOW;
  let beganThisRun = false;
  let lastUnseenAt = -Infinity;
  let sayLater: ReturnType<typeof setTimeout> | undefined;
  const sayUnseen = (first = ''): void => {
    sayLater = undefined;
    const { unseen, heading } = instance.state();
    if (unseen === 0) {
      if (first !== '') announce(first);
      return;
    }
    lastUnseenAt = performance.now();
    announce(FOLLOW_AGENT_ANNOUNCEMENTS.outOfView(unseen, heading, first));
  };
  const offState = instance.subscribe(() => {
    const state = instance.state();
    const began = state.following && !said.following && !beganThisRun;
    const more = state.unseen > said.unseen;
    said = state;
    if (began) {
      beganThisRun = true;
      if (sayLater !== undefined) clearTimeout(sayLater);
      sayUnseen(document.hasFocus() ? FOLLOW_AGENT_ANNOUNCEMENTS.beganHere : FOLLOW_AGENT_ANNOUNCEMENTS.began);
    } else if (more && sayLater === undefined) {
      const wait = lastUnseenAt + SAY_UNSEEN_EVERY_MS - performance.now();
      if (wait <= 0) sayUnseen();
      else sayLater = setTimeout(() => sayUnseen(), wait);
    }
    for (const listener of listeners) listener();
  });

  instance.working(useAgent.getState().busy);
  const offAgent = useAgent.subscribe((state, previous) => {
    if (state.busy === previous.busy) return;
    if (state.busy) beganThisRun = false;
    instance.working(state.busy);
  });
  const offRemote = onRemoteChange(() => queueMicrotask(() => follower === instance && instance.remoteChanged()));
  const offCamera = useCamera.subscribe((state, previous) => {
    if (state.camera !== previous.camera || state.width !== previous.width || state.height !== previous.height) instance.viewChanged();
  });
  const offPresence = usePresence.subscribe((state, previous) => {
    if (state.following === previous.following && state.leading === previous.leading) return;
    if (withPerson()) instance.stop();
    instance.heldChanged();
  });
  const offComments = useComments.subscribe((state, previous) => {
    if (state.draft && !previous.draft) stopFollowingAgent();
  });

  const press = (event: Event): void => {
    if (!onBanner(event.target)) takeOver();
  };
  const key = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') {
      if (onBanner(event.target) || MODIFIER_KEYS.has(event.key) || event.repeat) return;
      takeOver();
      return;
    }
    if (!instance.state().following || useComments.getState().draft) {
      takeOver();
      return;
    }
    if (event.repeat || event.defaultPrevented || isTypingTarget(event.target) || hasOpenOverlay()) return;
    if (!stopFollowingAgent()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of INTERRUPTS) window.addEventListener(type, press, { capture: true, passive: true });
  window.addEventListener('keydown', key, true);

  return () => {
    offState();
    offAgent();
    offRemote();
    offCamera();
    offPresence();
    offComments();
    if (sayLater !== undefined) clearTimeout(sayLater);
    for (const type of INTERRUPTS) window.removeEventListener(type, press, true);
    window.removeEventListener('keydown', key, true);
    instance.dispose();
    follower = null;
    for (const listener of listeners) listener();
  };
}

/** The person took over the view: following stops (and they hear so). */
function takeOver(): void {
  const instance = follower;
  if (!instance) return;
  const was = instance.state().following;
  instance.touched();
  if (was && !instance.state().following) announce(FOLLOW_AGENT_ANNOUNCEMENTS.ended);
}

/** Goes to the new work and follows the agent again. */
export function showAgentWork(): void {
  follower?.show();
}

/** Stops following the agent; returns whether it was following. */
export function stopFollowingAgent(): boolean {
  const stopped = follower?.stop() ?? false;
  if (stopped) announce(FOLLOW_AGENT_ANNOUNCEMENTS.ended);
  return stopped;
}

/** Hides the count of new work; the view stays where it is. */
export function dismissAgentWork(): void {
  follower?.dismiss();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const snapshot = (): FollowState => follower?.state() ?? IDLE_FOLLOW;

/** What the banner shows. */
export function useFollowAgent(): FollowState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
