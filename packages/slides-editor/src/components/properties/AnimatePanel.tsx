/**
 * The Animate tab in the right-hand properties panel.
 *
 * Shows the selected object's animation controls (`data-timing`), slide
 * advance / loop controls, and the full ordered list of animations on the
 * current slide with click-step badges, reordering, and live preview.
 */

import { type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Play, Plus, Trash2 } from 'lucide-react';
import {
  TIMING_BOUNDS,
  TIMING_EASINGS,
  TIMING_EFFECTS,
  pathKey,
  samePath,
  type NodePath,
  type NodeTiming,
  type Slide,
  type TimingEasing,
  type TimingEffect,
} from '@openartifactsai/slides-core';
import { Button } from '@openartifactsai/ui';
import { announce } from '@openartifactsai/editor-kit';
import { uiFormat, uiText } from '../../i18n/locale.ts';
import { ARRIVAL_MARK, ROW_MARK } from '../../lib/focus-landing.ts';
import { objectName } from '../../lib/object-names.ts';
import { changeCurrent } from '../../services/commands.ts';
import {
  animationAt,
  canMoveAnimation,
  canSplit,
  changeEffect,
  changeExit,
  changeStart,
  changeTiming,
  hasOwnAnimation,
  moveAnimationItem,
  removeAnimation,
  setByLines,
  slideAnimations,
  type StartMode,
} from '../../services/animation-order.ts';
import { deckMotionRules } from '../../services/deck-motion.ts';
import { useView } from '../../state/view.ts';
import { IconButton, Note, NumberInput, Row, Section, Segmented, SelectInput, SwitchInput, type Option } from './kit.tsx';
import { SELECTED_ROW } from './selected-row.ts';
import { targetLocked, type Target } from './shared.tsx';

const OWN = 'own';

function effectOptions(own: boolean): Option<TimingEffect | typeof OWN>[] {
  const effects = TIMING_EFFECTS.map((effect) => ({
    value: effect,
    label: effect.charAt(0).toUpperCase() + effect.slice(1),
  }));
  return own ? [{ value: OWN, label: uiText('Custom') }, ...effects] : effects;
}

function easingOptions(): Option<TimingEasing>[] {
  return TIMING_EASINGS.map((easing) => ({
    value: easing,
    label: easing,
  }));
}

export function AnimatePanel({ target }: { target: Target | null }): ReactNode {
  const previewTiming = useView((s) => s.previewTiming);
  if (!target) return null;
  const { slide, paths, nodes } = target;
  const locked = targetLocked(target);
  const single = nodes.length === 1 ? nodes[0]! : null;
  const singlePath = nodes.length === 1 ? paths[0]! : null;
  const { keyframes } = deckMotionRules();
  const animations = slideAnimations(slide, keyframes);
  const animation = singlePath ? animationAt(slide, singlePath, keyframes) : undefined;

  const change = (label: string, edit: (slide: Slide, path: NodePath) => Slide): void => {
    if (singlePath && !locked) changeCurrent(label, (s) => edit(s, singlePath));
  };
  const retime = (patch: NodeTiming): void => change(uiText('Animate'), (s, path) => changeTiming(s, path, patch));

  const triggerPreview = (key: string): void => {
    useView.getState().setPreviewTiming(key);
    window.setTimeout(() => {
      if (useView.getState().previewTiming === key) useView.getState().setPreviewTiming(null);
    }, 1200);
  };

  return (
    <div className="flex flex-col pb-2">
      {single && singlePath ? (
        <Section
          title={uiText('Animate')}
          actions={
            animation ? (
              <IconButton
                size="sm"
                label={uiText('Play animation')}
                icon={<Play className="size-3.5" />}
                onClick={() => triggerPreview(pathKey(singlePath))}
              />
            ) : undefined
          }
        >
          {!animation ? (
            <Row>
              <Button
                {...ARRIVAL_MARK}
                size="sm"
                variant="ghost"
                disabled={locked}
                icon={<Plus className="size-3.5" />}
                className="w-full justify-center"
                onClick={() => change(uiText('Animate'), (s, path) => changeEffect(s, path, 'fade', keyframes))}
              >
                {uiText('Animate')}
              </Button>
            </Row>
          ) : (
            <>
              <Row label={uiText('Effect')}>
                <SelectInput<TimingEffect | typeof OWN>
                  aria-label={uiText('Effect')}
                  disabled={locked}
                  value={animation.effect ?? OWN}
                  options={effectOptions(hasOwnAnimation(slide, animation.path))}
                  onChange={(effect) => change(uiText('Animate'), (s, path) => changeEffect(s, path, effect === OWN ? undefined : effect, keyframes))}
                />
              </Row>
              <Row label={uiText('Start')}>
                <Segmented<StartMode>
                  aria-label={uiText('Start')}
                  value={animation.withPrev ? 'with' : animation.auto || animation.step === 0 ? 'after' : 'click'}
                  options={[
                    { value: 'click', label: uiText('On click'), disabled: animation.fixed },
                    { value: 'with', label: uiText('With'), disabled: animation.fixed },
                    { value: 'after', label: uiText('After'), disabled: animation.fixed },
                  ]}
                  onChange={(mode) => change(uiText('Animate'), (s, path) => changeStart(s, path, mode))}
                />
              </Row>
              <Row label={uiText('Click')}>
                <NumberInput
                  aria-label={uiText('Click')}
                  disabled={locked || animation.fixed}
                  value={animation.step}
                  min={animation.exit ? 1 : 0}
                  max={50}
                  onCommit={(v) => retime({ step: v ?? 1 })}
                />
              </Row>
              <Row label={uiText('Duration')}>
                <NumberInput
                  aria-label={uiText('Duration')}
                  disabled={locked}
                  value={animation.duration / 1000}
                  min={TIMING_BOUNDS.durationMin / 1000}
                  max={TIMING_BOUNDS.durationMax / 1000}
                  step={0.1}
                  unit="s"
                  onCommit={(v) => retime({ duration: v !== null ? Math.round(v * 1000) : undefined })}
                />
              </Row>
              <Row label={uiText('Delay')}>
                <NumberInput
                  aria-label={uiText('Delay')}
                  disabled={locked}
                  value={animation.delay / 1000}
                  min={0}
                  max={60}
                  step={0.1}
                  unit="s"
                  onCommit={(v) => retime({ delay: v ? Math.round(v * 1000) : undefined })}
                />
              </Row>
              <Row label={uiText('Easing')}>
                <SelectInput<TimingEasing>
                  aria-label={uiText('Easing')}
                  disabled={locked}
                  value={TIMING_EASINGS.find((easing) => easing === animation.easing) ?? 'ease-out'}
                  options={easingOptions()}
                  onChange={(easing) => retime({ easing })}
                />
              </Row>
              {canSplit(animation) ? (
                <Row label={uiText('Line by line')}>
                  <SwitchInput
                    aria-label={uiText('Line by line')}
                    checked={Boolean(animation.node.buildIn?.by)}
                    onChange={(on) => change(uiText('Animate'), (s, path) => setByLines(s, path, on))}
                  />
                </Row>
              ) : null}
              {animation.effect || animation.exit ? (
                <Row label={uiText('Exit')}>
                  <SwitchInput
                    aria-label={uiText('Exit')}
                    checked={animation.exit}
                    onChange={(on) => change(uiText('Animate'), (s, path) => changeExit(s, path, on, keyframes))}
                  />
                </Row>
              ) : null}
              {!locked ? (
                <Row>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 className="size-3.5" />}
                    onClick={() => change(uiText('Remove'), removeAnimation)}
                  >
                    {uiText('Remove')}
                  </Button>
                </Row>
              ) : null}
            </>
          )}
        </Section>
      ) : null}

      <Section
        title={uiText('Order')}
        actions={
          animations.length > 0 ? (
            <IconButton
              size="sm"
              label={uiText('Play animation')}
              icon={<Play className="size-3.5" />}
              onClick={() => triggerPreview('*')}
            />
          ) : undefined
        }
      >
        {animations.length === 0 ? (
          <Note>{uiText('Select an element to add an animation.')}</Note>
        ) : (
          <div className="flex flex-col gap-1 px-3 py-1">
            {animations.map((item, idx) => {
              const key = pathKey(item.path);
              const selected = paths.some((p) => samePath(p, item.path));
              const active = previewTiming === '*' || previewTiming === key;
              return (
                <div
                  key={key}
                  {...ROW_MARK}
                  className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-xs ${
                    selected ? SELECTED_ROW : 'hover:bg-chrome-hover'
                  } ${active ? 'ring-1 ring-chrome-accent' : ''}`}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left focus-visible:outline-2 focus-visible:outline-chrome-accent"
                    onClick={() => useView.getState().select([item.path])}
                  >
                    <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded bg-chrome-field px-1 text-[10px] font-medium tabular-nums text-chrome-muted">
                      {item.step}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{objectName(item.node, null, false)}</span>
                    {item.exit ? <span className="shrink-0 text-[11px] text-chrome-muted">{uiText('Exit')}</span> : null}
                    <span className="shrink-0 text-[11px] text-chrome-muted">
                      {item.step === 0 || item.auto || item.withPrev || item.trigger ? (item.effect ?? uiText('Custom')) : uiFormat`On click ${item.step}`}
                    </span>
                  </button>
                  <span className="sr-only">{uiFormat`Click ${item.step}`}</span>
                  {!locked ? (
                    <div className="flex shrink-0 items-center">
                      <IconButton
                        size="sm"
                        label={uiText('Move earlier')}
                        disabled={!canMoveAnimation(animations, idx, -1)}
                        icon={<ArrowUp className="size-3" />}
                        onClick={() => {
                          changeCurrent(uiText('Order changed'), (s) => moveAnimationItem(s, idx, -1, keyframes));
                          announce(uiText('Order changed'));
                        }}
                      />
                      <IconButton
                        size="sm"
                        label={uiText('Move later')}
                        disabled={!canMoveAnimation(animations, idx, 1)}
                        icon={<ArrowDown className="size-3" />}
                        onClick={() => {
                          changeCurrent(uiText('Order changed'), (s) => moveAnimationItem(s, idx, 1, keyframes));
                          announce(uiText('Order changed'));
                        }}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Section>
    </div>
  );
}
