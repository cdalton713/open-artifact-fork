import { readRecordInput, readRecordingSettings, type RecordingSettings } from '@openartifactsai/motion-core';
import { storedFlags, videoFlags } from '../host/flags.ts';

export function recordingSettings(): RecordingSettings {
  const settings = readRecordingSettings(readRecordInput(storedFlags())?.recording);
  const flags = videoFlags();
  return { ...settings, clean: flags.voiceCleanup, polish: flags.voicePolish };
}
