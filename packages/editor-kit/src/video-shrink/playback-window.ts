import type { PlayedCut, PlayedPart } from '../video-codecs/edit-list.ts';
import type { ShrinkPlan } from './plan.ts';

interface MovieWindow {
  trim: ShrinkPlan['trim'];
  picture: PlayedPart[] | null;
  sound: PlayedPart[] | null;
}

function within(parts: PlayedPart[], start: number, end: number): PlayedPart[] {
  const spans: PlayedPart[] = [];
  for (const part of parts) {
    const left = Math.max(part.at, start);
    const right = Math.min(part.at + part.length, end);
    if (right <= left) continue;
    spans.push({ at: left - start, from: part.from + (left - part.at), length: right - left });
  }
  return spans;
}

/** A trim is in playback seconds. Decoders see file seconds, starting at the
 * first sample either track needs. Copied packets retain their original times. */
export function movieWindow(cut: PlayedCut | null, trim: ShrinkPlan['trim'], transcodeSound: boolean): MovieWindow {
  if (!cut) return { trim, picture: null, sound: null };
  const start = trim?.start ?? 0;
  const end = trim?.end ?? cut.length;
  const picture = within(cut.picture, start, end);
  const sound = cut.sound ? within(cut.sound, start, end) : [{ at: 0, from: start, length: end - start }];
  const decoded = transcodeSound ? picture.concat(sound) : picture;
  if (!decoded.length) throw new Error('The selected range contains no samples.');
  const first = Math.max(0, Math.min(...decoded.map(part => part.from)));
  const last = Math.max(...decoded.map(part => part.from + part.length));
  for (const part of decoded) part.from -= first;
  return { trim: { start: first, end: last }, picture, sound };
}
