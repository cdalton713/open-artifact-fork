import {
  fileParts, playedCut, playedSpans,
  type PlayedCut, type PlayedPart,
} from '@openartifactsai/editor-kit/video-codecs';
import { EncodedAudioPacketSource, EncodedPacketSink, type Input, type InputVideoTrack, type Output } from 'mediabunny';
import { VideoPartError } from './problem.ts';

export const CADENCE_SAMPLES = 120;

export function variableCadence(timestamps: number[], average: number): boolean {
  if (!(average > 0) || timestamps.length < 2) return false;
  const times = timestamps.slice().sort((a, b) => a - b);
  const steps = times.slice(1).map((time, i) => time - times[i]!).sort((a, b) => a - b);
  return steps[Math.floor(steps.length / 4)]! * average * 1.1 < 1;
}

export async function unevenFrames(track: InputVideoTrack, average: number): Promise<boolean> {
  const times: number[] = [];
  const packets = new EncodedPacketSink(track);
  for await (const packet of packets.packets(undefined, undefined, { metadataOnly: true })) {
    times.push(packet.timestamp);
    if (times.length === CADENCE_SAMPLES) break;
  }
  return variableCadence(times, average);
}

export async function movieCut(file: Blob, input: Input, picture: InputVideoTrack): Promise<PlayedCut | null> {
  const parts = await fileParts(file);
  if (!parts.get(picture.id)) return null;
  const track = await input.getPrimaryAudioTrack().catch(() => null);
  const duration = track && !parts.has(track.id) ? await track.computeDuration() : 0;
  return playedCut(parts, picture.id, track?.id ?? null, duration);
}

interface PartWindow {
  trim: { start: number; end: number };
  picture: PlayedPart[];
  sound: PlayedPart[];
}

/** Only decode the source interval needed for the selection. Both processors receive time relative to that interval. */
export function selectionWindow(cut: PlayedCut, from: number, to: number, decodeSound: boolean): PartWindow {
  const select = (track: PlayedPart[]): PlayedPart[] =>
    track.flatMap((part) => {
      const omitted = Math.max(0, from - part.at);
      const length = Math.min(part.length, to - part.at) - omitted;
      return length > 0 ? [{ at: part.at + omitted - from, from: part.from + omitted, length }] : [];
    });
  const picture = select(cut.picture);
  const sound = select(cut.sound ?? [{ from: 0, at: 0, length: cut.length }]);
  const ranges = decodeSound ? picture.concat(sound) : picture;
  if (ranges.length === 0) throw new VideoPartError('unreadable');
  const start = Math.min(...ranges.map((p) => p.from));
  const end = Math.max(...ranges.map((p) => p.from + p.length));
  for (const part of ranges) part.from -= start;
  return { trim: { start, end }, picture, sound };
}

/** A decoder without an audio encoder can still keep compatible packets on the movie clock. */
export async function copySelectedSound(input: Input, output: Output, selected: PlayedPart[]): Promise<() => Promise<void>> {
  const track = await input.getPrimaryAudioTrack();
  const config = await track?.getDecoderConfig();
  if (!track?.codec || !config) throw new VideoPartError('unreadable');
  const packets = new EncodedPacketSink(track);
  const source = new EncodedAudioPacketSource(track.codec);
  output.addAudioTrack(source);
  return async () => {
    const last = selected.at(-1);
    if (last) {
      const start = await packets.getPacket(selected[0]!.from);
      for await (const packet of packets.packets(start ?? undefined)) {
        if (packet.timestamp >= last.from + last.length) break;
        const [piece] = playedSpans(selected, packet.timestamp, packet.timestamp + packet.duration);
        if (piece?.start !== packet.timestamp) continue;
        await source.add(packet.clone({ timestamp: piece.at }), { decoderConfig: config });
      }
    }
    source.close();
  };
}
