/**
 * `@openartifactsai/media-providers`: a command source for the daemon's media gateway, for the vendors it knows
 * (OpenAI, ElevenLabs, Google Gemini, Volcengine Ark, and many more speech vendors through Speech SDK). The daemon
 * starts `bin.ts` once a request; this module is the same thing to import.
 */

import type { MediaProviderInfo } from '@openartifactsai/protocol';
import { providerCatalog } from './providers/index.ts';

export { describeSource, keyOf, runRequest } from './run.ts';
export { MEDIA_PROVIDERS, providerCatalog, providerNamed } from './providers/index.ts';
export type { DescribeContext, Env, MediaProvider, RunContext, SpeechPlan, SpokenLine } from './providers/types.ts';
export { errorInfoOf, failureFromStatus, failureFromTask, KEY_MASK, KEY_PIECE_MIN, KEY_REFUSED_MESSAGE, MediaFailure, scrubDeep, scrubKey } from './failure.ts';
export { isLoopbackUrl } from './http.ts';
export { assignWords, pcmToWav, segmentsFromTokens, wordsFromCharacters, type TimedToken } from './audio.ts';
export { OPENAI_BASE_URL, OPENAI_VOICES } from './providers/openai.ts';
export { ELEVENLABS_BASE_URL, ELEVENLABS_DEFAULT_VOICE } from './providers/elevenlabs.ts';
export { GEMINI_BASE_URL } from './providers/gemini.ts';
export { ARK_BASE_URL } from './providers/ark.ts';
export {
  findSpeechSdk,
  locateSpeechSdk,
  SPEECH_SDK,
  SPEECH_SDK_PROVIDERS,
  SPEECH_SDK_VERSION,
  speechSdkFolders,
  splitSdkModel,
  type SpeechSdkEntry,
  type SpeechSdkVendor,
} from './providers/speech-sdk.ts';

/** The catalog, one entry a provider (what `bin.ts providers` prints). */
export const PROVIDERS: readonly MediaProviderInfo[] = Object.freeze(providerCatalog());
