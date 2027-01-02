import { snapSceneDuration, type ClockPart } from '@openartifactsai/motion-core';
import { sceneLengthBounds } from '../recut/bounds.ts';
import { VOICE_FIT_SLACK } from '../recut/voice-fit.ts';
import { speechTime } from './speech-clock.ts';
import { END_MARGIN, LINE_GAP } from './lines.ts';

export { speechTime } from './speech-clock.ts';

interface TimedLine {
  at: number;
  dur: number;
  audio: string;
}

interface Interval {
  start: number;
  end: number;
}

function sharedTime(a: Interval, b: Interval): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

interface Retime {
  start: number;
  seconds: number;
  added: number;
}

function project(time: number, edit: Retime): number {
  const position = (time - edit.start) / edit.seconds;
  return time + edit.added * Math.max(0, Math.min(1, position));
}

/** The scene with the largest share of this line gets any extra time its recording needs. */
export function lengthsForVoice(
  parts: readonly ClockPart[],
  lines: readonly TimedLine[],
  end: number,
  durations: ReadonlyMap<string, number | null>,
): Map<number, number> | null {
  const edits = new Map<number, number>();
  const track = parts.map((part) => ({
    ...part,
    start: speechTime(parts, part.playStart),
    playDur: Math.max(part.filmDur, part.playDur),
  }));
  const cues = lines.filter(({ audio }) => durations.get(audio) !== null).map((line) => {
    const start = speechTime(parts, line.at);
    return { start, original: speechTime(parts, line.at + line.dur) - start, length: durations.get(line.audio) };
  });
  let finish = speechTime(parts, end);
  for (const [i, cue] of cues.entries()) {
    if (!cue.length || cue.length <= cue.original + VOICE_FIT_SLACK) continue;
    const stop = cue.start + cue.original;
    const share = (index: number, until: number): number => {
      const scene = track[index]!;
      return sharedTime({ start: cue.start, end: until }, { start: scene.start, end: scene.start + scene.playDur });
    };
    let winner = 0;
    for (let index = 1; index < track.length; index++) {
      if (share(index, stop) > share(winner, stop)) winner = index;
    }
    const chosen = track[winner];
    const due = [{ edge: finish, gap: END_MARGIN }];
    const following = cues[i + 1];
    if (following) due.push({ edge: following.start, gap: LINE_GAP });
    if (chosen && stop <= chosen.start + chosen.playDur + VOICE_FIT_SLACK) due.push({ edge: chosen.start + chosen.playDur, gap: 0 });
    let growth = 0;
    let missing = 0;
    for (const { edge, gap } of due) {
      const short = cue.start + cue.length - Math.max(stop, edge - gap);
      if (short <= VOICE_FIT_SLACK) continue;
      if (!chosen || parts[winner]!.playDur < chosen.filmDur) return null;
      const editable = share(winner, edge);
      if (!editable) return null;
      missing = Math.max(missing, short);
      growth = Math.max(growth, chosen.playDur * short / editable);
    }
    if (!chosen || !growth) continue;
    const seconds = chosen.playDur;
    const next = snapSceneDuration(seconds + growth - 1e-7, Math.ceil);
    const room = sceneLengthBounds(track, winner);
    if (!room || next > room.max || next - seconds > missing + Math.max(1, missing)) return null;
    const edit = { start: chosen.start, seconds, added: next - seconds };
    chosen.playDur = next;
    edits.set(winner, next);
    finish = project(finish, edit);
    for (const part of track) part.start = project(part.start, edit);
    for (const later of cues.slice(i + 1)) later.start = project(later.start, edit);
  }
  return edits;
}
