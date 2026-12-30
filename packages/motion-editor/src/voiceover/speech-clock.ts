/** Speech follows a faster picture but keeps its recorded pace in a lengthened scene. */
export interface SpeechPart {
  playStart: number;
  playDur: number;
  filmDur: number;
}

/** Seconds of recording consumed up to this point on the timeline, including any time past the cut. */
export function speechTime(parts: readonly SpeechPart[], played: number): number {
  let time = played;
  for (const part of parts) {
    if (part.playStart >= played) break;
    const saved = part.filmDur - part.playDur;
    if (saved > 0 && part.playDur > 0) time += saved * Math.min(1, (played - part.playStart) / part.playDur);
  }
  return time;
}

/** Convert recorded time to timeline time, applying each fast scene in playback order. */
export function playbackTime(parts: readonly SpeechPart[], recorded: number): number {
  let time = recorded;
  for (const part of parts) {
    if (time <= part.playStart) break;
    const saved = part.filmDur - part.playDur;
    if (saved > 0 && part.playDur > 0) time -= saved * Math.min(1, (time - part.playStart) / part.filmDur);
  }
  return time;
}

export function spokenLength(parts: readonly SpeechPart[], line: { at: number; dur: number }): number {
  return speechTime(parts, line.at + line.dur) - speechTime(parts, line.at);
}
