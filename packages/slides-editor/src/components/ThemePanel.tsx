/**
 * The Theme tab of the properties panel: restyle the whole deck from an
 * installed design system's look.
 *
 * - Looks: "Original look" (the deck as it was before any restyle), then
 *   every theme of every installed system (up to eight each) as a tile with
 *   the current slide in it. Resting the pointer on one shows it on the
 *   stage. Picking one rewrites every slide's colours and its heading and
 *   body faces as one undo step; the arrow keys move between looks and apply
 *   them as they go.
 * - Recent: the deck remembers its last two looks, to switch straight back.
 * - Slides still wearing an earlier look (added in the old palette) are
 *   pointed out, with "Apply to all slides".
 * - Design systems: each installed system, how its copy compares with the
 *   system it came from, and Sync (or automatic sync) for who can change the
 *   deck.
 * - Fonts: the heading and body typefaces across the deck.
 * - Palette: the colour roles the deck's colours were read as, each to change
 *   on every slide at once.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Bot, Paintbrush } from 'lucide-react';
import { cn } from '@openartifactsai/ui';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { sendToAgent, useAgent } from '../services/agent.ts';
import { useDesignSystems } from '../services/design-systems.ts';
import { MAX_RESTYLE_COLORS } from '../services/theme/analysis.ts';
import { lookTitle, readThemeState, restyledDeck, slideInLooks } from '../services/theme/look-plan.ts';
import { editedTheme } from '../services/theme/palette-edit.ts';
import { ORIGINAL_LOOK, readThemeMemory, stackFor } from '../services/theme/restyle.ts';
import { drawnWith, facesToShow, loadShown } from '../services/theme/shown-faces.ts';
import { applyCurrentLookToAll, applyLook, deckFontPutter, lookOptions, type LookOption } from '../services/theme/theme.ts';
import { FontMenu } from './FontMenu.tsx';
import { LookTile } from './LookTile.tsx';
import { PaletteRows } from './PaletteRows.tsx';
import { endLookPreview } from './stage/look-preview.ts';
import { Button, Note, Row, Section, SwitchInput } from './properties/kit.tsx';
import { TextStyles } from './TextStyles.tsx';
import type { SystemCopyStatus } from '@openartifactsai/runtime';
import { useSystemCopy } from '@openartifactsai/editor-kit/react';
import { resolveSrc, session } from '../services/session.ts';
import { flush } from '../services/sync.ts';

/** Why an automatic sync is paused, and what to do about it. */
function pauseText({ pause, by }: NonNullable<SystemCopyStatus['auto']>): string | null {
  if (pause === 'edited') return uiText('Paused: this copy was changed here.');
  if (pause === 'files') return uiText('Paused: the update needs files this copy does not have. Ask your agent to install the system again.');
  if (pause === 'access') return uiFormat`Paused: ${by || uiText('Someone')} can no longer edit this or open the system. Turn it off and on to sync with your access.`;
  return pause === 'site' ? uiText('Paused: this is published to a site. Turn on automatic sync there.') : null;
}

/** One installed system: its name (a link where the viewer can open it), how its copy compares, Sync, and automatic sync. */
function SystemCopyRow({ namespace, title, readOnly }: { namespace: string; title: string; readOnly: boolean }): ReactNode {
  const copy = useSystemCopy(session().artifact, namespace, undefined, flush);
  const status = copy?.status ?? null;
  const text = !copy ? '' : copy.failed === 'sync' ? uiText('Could not sync this copy.') : copy.failed ? uiText('Could not check the source.')
    : status?.state === 'behind' ? [status.changed ? uiText('Behind source') : '', status.removed ? uiFormat`${status.removed} removed from source` : ''].filter(Boolean).join(' \u00b7 ')
    : status?.state === 'current' ? uiText('Up to date') : status?.state === 'missing' ? uiText('Installed copy missing') : status ? uiText('Source not found') : uiText('Checking source\u2026');
  const auto = status?.auto;
  const paused = auto ? pauseText(auto) : null;
  return (
    <div className="px-4 text-[12px]">
      <div className="flex min-h-8 items-center gap-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-chrome-fg">
            {status?.open ? <a href={status.open} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">{title}</a> : title}
          </span>
          {text ? <span role="status" className="block truncate text-chrome-muted">{text}</span> : null}
        </span>
        {copy && status?.changed && !readOnly ? (
          <Button variant="secondary" disabled={copy.busy} onClick={() => void copy.sync()}>
            {copy.busy ? uiText('Syncing\u2026') : auto?.pause === 'edited' ? uiText('Sync and replace') : uiText('Sync')}
          </Button>
        ) : null}
      </div>
      {copy && auto ? (
        <label className="flex min-h-7 items-center justify-between gap-2 text-chrome-fg">
          <span>{uiText('Automatically sync updates')}</span>
          <SwitchInput aria-label={uiText('Automatically sync updates')} checked={auto.on} disabled={copy.busy || readOnly || !auto.may} onChange={(on) => void copy.setAutomatic(on)} />
        </label>
      ) : null}
      {paused ? <p role="status" className="pb-1 leading-[1.45] text-chrome-muted">{paused}</p> : null}
    </div>
  );
}

/** A strip of colour chips. */
function Swatches({ colors, className }: { colors: readonly string[]; className?: string }): ReactNode {
  return (
    <span className={cn('flex shrink-0 overflow-hidden rounded-[4px] shadow-[0_0_0_1px_var(--chrome-line)]', className)} aria-hidden>
      {colors.map((color, i) => (
        <span key={i} className="h-full w-3" style={{ background: color }} />
      ))}
    </span>
  );
}

/** The Theme tab. */
export function ThemePanel(): ReactNode {
  const slides = useDeck((s) => s.slides);
  const index = useDeck((s) => s.index);
  const readOnly = useDeck((s) => s.readOnly);
  const disabled = readOnly;
  const systems = useDesignSystems((s) => s.systems);
  const agent = useAgent((s) => s.status);
  const list = useRef<HTMLDivElement>(null);

  const deck = useMemo(() => ({ index, slides }), [index, slides]);
  const entries = useMemo(() => restyledDeck(deck).pages, [deck]);
  const memoryRaw = useMemo(() => readThemeMemory(index), [index]);
  const state = useMemo(() => editedTheme(entries, index) ?? readThemeState(entries, memoryRaw, systems), [entries, index, memoryRaw, systems]);
  const { analysis, memory, current, strays } = state;

  const original: LookOption = useMemo(() => {
    const colors = memory?.original.colors ?? Object.fromEntries(analysis.slots.map((s) => [s.id, s.value]));
    const pick = (...ids: string[]): string => ids.map((id) => colors[id]).find(Boolean) ?? '#ffffff';
    return {
      id: ORIGINAL_LOOK,
      title: uiText('Original look'),
      subtitle: uiText('How the deck looked before'),
      swatches: [pick('background', 'surface'), pick('text', 'muted', 'on-inverse'), pick('accent', 'text'), pick('surface', 'background'), pick('muted', 'text')],
      ...(memory?.original.heading ? { sample: memory.original.heading } : {}),
    };
  }, [memory, analysis]);
  const options = useMemo(() => lookOptions(systems, original), [systems, original]);
  const titleOf = (id: string): string => {
    const found = options.find((o) => o.id === id);
    return found ? lookTitle(found) : (memory?.recent.find((r) => r.look === id)?.title ?? uiText('an earlier look'));
  };

  const onStage = useView((s) => s.current);
  /** The deck as a press on the palette found it: the tiles do not follow a color being dragged. */
  const [pressed, setPressed] = useState<typeof deck | null>(null);
  const pictured = useDeferredValue(pressed ?? deck);
  const faces = useMemo(() => facesToShow(systems, index.faces), [systems, index.faces]);
  useEffect(() => loadShown(faces, resolveSrc), [faces]);
  useEffect(() => endLookPreview, []);
  const drawn = useMemo(() => drawnWith(faces), [faces]);
  const shown = useMemo(() => slideInLooks(onStage, pictured, systems, drawn), [onStage, pictured, systems, drawn]);

  const pick = (id: string): void => {
    endLookPreview();
    if (readOnly) return;
    if (id === current) return;
    if (id === ORIGINAL_LOOK && !memory) return;
    applyLook(id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>('[data-look]') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : Math.max(0, Math.min(buttons.length - 1, (at < 0 ? 0 : at) + (event.key === 'ArrowDown' ? 1 : -1)));
    const button = buttons[next];
    if (!button) return;
    event.preventDefault();
    button.focus();
    // Moving between looks applies them as it goes (each one undo step).
    pick(button.dataset.look ?? '');
  };

  const deckFonts = useMemo(() => {
    const all = entries.map((entry) => entry.slide);
    return { heading: stackFor(all, analysis.heading), body: stackFor(all, analysis.body) };
  }, [entries, analysis]);
  const fontMenu = (which: 'heading' | 'body', name: string): ReactNode => (
    <FontMenu
      stack={deckFonts[which] || null}
      inherited={uiText('Default (system font)')}
      base={uiText('Default (system font)')}
      name={(font) => `${name}: ${font}`}
      disabled={disabled}
      target={() => deckFontPutter(which)}
    />
  );

  const recent = memory?.recent.slice(1).filter((r) => r.look !== current) ?? [];

  return (
    <div className="flex min-w-0 flex-col">
      <Section title={uiText('Look')}>
        {systems.length === 0 ? (
          <>
            <Note>{uiText('Install a design system in this deck to restyle every slide from its colors and fonts.')}</Note>
            {agent.available && !readOnly ? (
              <div className="px-4 py-1">
                <Button
                  variant="secondary"
                  icon={<Bot />}
                  onClick={() => void sendToAgent('Install a design system in this deck (copy it under project/ds/ and list it in deck.json designSystems) so I can restyle the slides from the Theme panel.')}
                >
                  {uiFormat`Ask ${agent.name} to add one`}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
        {!memory && analysis.over ? (
          <Note>
            {uiFormat`This deck uses ${analysis.distinct} colors (at most ${MAX_RESTYLE_COLORS} can be restyled automatically). Ask ${agent.name} to redo its look instead.`}
          </Note>
        ) : null}
        <div ref={list} role="listbox" aria-label={uiText('Looks')} aria-disabled={disabled || undefined} onKeyDown={onKeyDown} className={cn('flex flex-col gap-0.5 px-2.5', disabled && 'pointer-events-none opacity-50')}>
          {options
            .filter((o) => o.id !== ORIGINAL_LOOK || memory)
            .map((option) => (
              <LookTile key={option.id || 'original'} option={option} shown={shown.get(option.id) ?? null} sample={option.sample && drawn(option.sample)} current={option.id === current} tabStop={option.id === current || (!memory && option === options[1])} onPick={() => pick(option.id)} />
            ))}
          {!memory && systems.length > 0 ? <Note className="px-1.5">{uiText('The deck wears its own look. Pick one to restyle every slide; Original look brings it back.')}</Note> : null}
        </div>
        {recent.length ? (
          <Row label={uiText('Recent')}>
            {recent.map((r) => (
              <Button key={r.look || 'original'} variant="ghost" className="min-w-0 truncate px-1.5" disabled={disabled} onClick={() => pick(r.look)} title={uiFormat`Switch back to ${titleOf(r.look)}`}>
                <Swatches className="h-3" colors={[r.colors.background, r.colors.text, r.colors.accent].filter((c): c is string => Boolean(c))} />
                <span className="truncate">{titleOf(r.look)}</span>
              </Button>
            ))}
          </Row>
        ) : null}
        {strays.length && memory?.recent[0] ? (
          <div className="mx-4 mt-1 flex flex-col gap-1.5 rounded-[8px] bg-chrome-field p-2.5">
            <span className="text-[12px] leading-[1.45] text-chrome-fg">
              {strays.length === 1
                ? uiFormat`1 slide still uses colors from an earlier look. Make it ${titleOf(current)} too?`
                : uiFormat`${strays.length} slides still use colors from an earlier look. Make them ${titleOf(current)} too?`}
            </span>
            <Button variant="secondary" icon={<Paintbrush />} disabled={disabled} onClick={applyCurrentLookToAll} className="self-start">
              {uiText('Apply to all slides')}
            </Button>
          </div>
        ) : null}
      </Section>
      {systems.length ? (
        <Section title={uiText('Design systems')}>
          {systems.map((system) => <SystemCopyRow key={system.namespace} namespace={system.namespace} title={system.title} readOnly={readOnly} />)}
        </Section>
      ) : null}
      <Section title={uiText('Fonts')}>
        <Row label={uiText('Headings')} tip={uiText('The typeface of every heading in the deck')}>
          {fontMenu('heading', uiText('Heading font'))}
        </Row>
        <Row label={uiText('Body')} tip={uiText('The typeface of body text across the deck')}>
          {fontMenu('body', uiText('Body font'))}
        </Row>
      </Section>
      <TextStyles entries={entries} faces={index.faces} disabled={disabled} />
      {analysis.slots.length ? (
        <Section title={uiText('Palette')} collapsible>
          <PaletteRows slots={analysis.slots.slice(0, 24)} disabled={disabled} onPress={(down) => setPressed(down ? deck : null)} />
          <Note>{uiText('How the deck\u2019s colors were read. A look maps each role to the design system\u2019s matching color.')}</Note>
        </Section>
      ) : null}
    </div>
  );
}
