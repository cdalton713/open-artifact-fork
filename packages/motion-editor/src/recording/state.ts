import { create } from 'zustand';
import type { TakeSpan } from '@openartifactsai/motion-core';

export type RecordPhase =
  | { kind: 'idle' }
  | { kind: 'choose' }
  | { kind: 'starting' }
  | { kind: 'recording'; startedAt: number; face: MediaStream | null; longest: number }
  | { kind: 'making'; progress: number }
  | { kind: 'saving'; waiting: boolean }
  /** Recording or making the files failed; `retry`: making them again may work. */
  | { kind: 'unmade'; said: string; retry: boolean }
  /** The files are made but did not go into the film: trying again stores them again. */
  | { kind: 'unsaved'; said: string }
  | { kind: 'added'; id: string; scene: number; blank: boolean; silent: boolean; row?: string };

interface RecordState {
  phase: RecordPhase;
  /** The scene the recording goes after; `null`: last. */
  after: string | null;
  /** Started with the rows showing and no scene to follow: the take goes on rows at the playhead. */
  toRow: boolean;
}

export const useRecord = create<RecordState>()(() => ({ phase: { kind: 'idle' }, after: null, toRow: false }));

export type VoicePhase =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'recording'; span: TakeSpan; startedAt: number; face: MediaStream | null }
  | { kind: 'making'; progress: number; waiting?: boolean; written?: boolean }
  | { kind: 'unsaved'; said: string }
  | { kind: 'refused'; said: string };

interface VoiceState {
  phase: VoicePhase;
}

export const useVoiceTake = create<VoiceState>()(() => ({ phase: { kind: 'idle' } }));

/** The exporter reads these lightweight stores without loading the recording controls. */
export const recordingIdle = (): boolean => useRecord.getState().phase.kind === 'idle' && useVoiceTake.getState().phase.kind === 'idle';
