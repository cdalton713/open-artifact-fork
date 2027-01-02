import { uiText } from '../i18n/labels.ts';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Check, ChevronDown, Play, Square } from 'lucide-react';
import { SAMPLE_VOICES, changeNarrator, type Narrator } from '@openartifactsai/motion-core';
import { Button, Menu, MenuItem, MenuSeparator, toast } from '@openartifactsai/ui';
import { sendAgentRequest } from '../agent/send.ts';
import { pause } from '../engine/actions.ts';
import { assetUrl } from '../host/assets.ts';
import { useFilm } from '../stores/film.ts';
import { useVoiceover } from './store.ts';
import { voiceSamples, type SampleClips } from './samples.ts';

const voiceName = (id: string): string => SAMPLE_VOICES.some((name) => name === id) ? id.charAt(0).toUpperCase() + id.slice(1) : id;

/** Preview local samples only. Making new recordings goes through the film's agent. */
export function NarratorPicker({ keys, locked }: { keys: readonly string[]; locked: boolean }): ReactElement | null {
  const group = useFilm((s) => s.meta?.narrators);
  const assets = useFilm((s) => s.film?.assets);
  const [picked, pick] = useState('');
  const [open, setOpen] = useState(false);
  const [requested, setRequested] = useState('');
  const [samples, setSamples] = useState<SampleClips | null>(null);
  const [playing, setPlaying] = useState('');
  const audio = useRef<HTMLAudioElement | null>(null);
  const asked = useVoiceover((s) => s.asked);
  const first = useVoiceover((s) => s.lines?.[0]?.audio);
  const list = group?.voices ?? [];
  const active = list.find((v) => v.id === picked) ?? list[0];
  const off = asked || locked;
  const source = ({ sample, id }: Narrator): string | null => {
    const assetName = sample ?? (id === group?.voice ? first : undefined);
    const clip = assets?.find((a) => a.name === assetName && a.mime.startsWith('audio/'));
    return clip ? assetUrl(clip.ref) : null;
  };
  useEffect(() => {
    if (off) setOpen(false);
    if (!asked) setRequested('');
  }, [off, asked]);
  useEffect(() => {
    if (!open) {
      pick('');
      setPlaying('');
      return;
    }
    return () => {
      audio.current?.pause();
      audio.current = null;
    };
  }, [open]);
  useEffect(() => {
    if (!open || samples) return;
    let here = true;
    void voiceSamples().then((found) => {
      if (here) setSamples(found);
    });
    return () => {
      here = false;
    };
  }, [open, samples]);
  if (!active || list.length < 2) return null;
  const preview = (id: string, url: string | undefined): void => {
    pick(id);
    const previous = audio.current;
    audio.current = null;
    previous?.pause();
    setPlaying('');
    if (!url || playing === id) return;
    pause();
    const player = new Audio(url);
    audio.current = player;
    setPlaying(id);
    const finish = (failed = false): void => {
      if (audio.current !== player) return;
      audio.current = null;
      setPlaying('');
      if (failed) toast.add({ title: uiText('Could not play this sample') });
    };
    player.onended = () => finish();
    void player.play().catch(() => finish(true));
  };
  const record = async (): Promise<void> => {
    const next = changeNarrator(active.id);
    if (!next || locked) return;
    audio.current?.pause();
    setPlaying('');
    setRequested(active.id);
    useVoiceover.getState().sent(keys);
    const result = await sendAgentRequest(next);
    if (result !== 'sent') useVoiceover.getState().settled();
  };
  const shown = group?.voice ? voiceName(group.voice) : uiText('Choose a voice');
  const label = requested && asked ? uiText('Recording in {0}\u2026', voiceName(requested)) : shown;
  return (
    <div data-narrator="" className="flex min-w-0 items-center gap-2 text-xs">
      <span>{uiText('Voice')}</span>
      <Menu
        open={open}
        onOpenChange={setOpen}
        scrolls
        trigger={
          <Button size="sm" className="min-w-0 flex-1 justify-between" aria-label={uiText('Voice, {0}', label)} disabled={off}>
            <span className="truncate">{label}</span>
            <ChevronDown className="size-3.5" />
          </Button>
        }
      >
        {list.map((option) => {
          const direct = source(option);
          const url = direct ?? samples?.get(option.id);
          const selected = (picked || group?.voice) === option.id;
          const audible = playing === option.id;
          const action = url ? (audible ? uiText('Stop sample') : direct ? uiText('Play voice sample') : uiText('Play synthesized sample')) : undefined;
          return (
            <MenuItem
              key={option.id}
              stays
              current={selected}
              data={{ 'data-voice-sample': option.id, 'data-playing': String(audible) }}
              title={action}
              description={action}
              icon={url ? (audible ? <Square className="size-3.5" /> : <Play className="size-3.5" />) : null}
              onSelect={() => preview(option.id, url)}
            >
              <span className="flex min-w-36 items-center justify-between gap-1">
                {voiceName(option.id)}
                {selected && <Check className="size-3.5" />}
              </span>
            </MenuItem>
          );
        })}
        <MenuSeparator />
        <MenuItem
          data={{ 'data-narrator-ask': '' }}
          description={uiText('Asks the agent in the chat to record every line again in this voice.')}
          onSelect={() => void record()}
          disabled={off}
        >
          {uiText('Record in {0}', voiceName(active.id))}
        </MenuItem>
      </Menu>
    </div>
  );
}
