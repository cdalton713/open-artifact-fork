/**
 * `@openartifactsai/model-gateway`: runs a page's `sample` calls against a model source. It uses only web platform APIs
 * (`fetch`, `AbortSignal`, `ReadableStream`, `TextDecoder`, `crypto.subtle`), so the same code serves the local daemon
 * and a browser or edge host.
 */

export type { FetchLike, ModelProvider, ProviderDescription, RoundRequest, RoundResult, Turn } from './types.ts';
export { cancelled, errorMessageOf, failureFromStatus, isRedirect, KEY_MASK, KEY_REFUSED_MESSAGE, KEY_STORE_MESSAGE, NO_REDIRECT, REDIRECT_MESSAGE, SampleFailure, scrubFailure, scrubKey, toSampleFailure } from './failure.ts';
export { deadline, type Deadline, type DeadlineReason } from './signals.ts';
export { readSse, type SseMessage } from './sse.ts';
export { dataUrl, inputTurns, toolNameOf } from './turns.ts';
export { framingPrompt, LAST_ROUND_NOTE, type FramingOptions } from './framing.ts';
export { resolveTierModel, tierModel, tierOfModel, type TierResolution, type TierSource } from './tiers.ts';
export { limitsFor } from './limits.ts';
export { MemoryCallCounter, SampleLimiter, startOfDay, type CallCounter, type DayLimit, type LimiterState, type SampleLimiterOptions } from './limiter.ts';
export { SampleCache, sampleCacheKey, SharedRun, type CacheKeyParts, type SampleCacheOptions } from './cache.ts';
export { runRounds, type RoundLoopRequest, type RoundLoopResult, type RunTools } from './loop.ts';
export {
  emulateTools,
  parseToolReply,
  TextToolsProvider,
  textToolsPrompt,
  TOOL_CALLS_INFO,
  TOOL_RESULT_INFO,
  toolCallsText,
  toolReplyOpening,
  toolResultsText,
  type ParsedToolReply,
  type TextToolCall,
} from './text-tools.ts';
export {
  ModelGateway,
  type GatewayCall,
  type GatewayHost,
  type ModelGatewayOptions,
  type ResolvedSource,
  type SampleCallContext,
} from './gateway.ts';
export type { KeySourceOptions } from './providers/http.ts';
export { OpenAIProvider } from './providers/openai.ts';
export { GeminiProvider } from './providers/gemini.ts';
export { AnthropicProvider } from './providers/anthropic.ts';

export {
  applyModelsSet,
  baseUrlOf,
  cleanProvider,
  createKeyProvider,
  ENV_KEY,
  carryKey,
  cleanHarnessChoice,
  expandVariables,
  HARNESS_MODEL,
  harnessChoiceProblem,
  hostOfUrl,
  KEY_REENTER_MESSAGE,
  KEY_REFERENCE_MESSAGE,
  keyMayFollow,
  keyOf,
  keySource,
  KIND_LABELS,
  labelOf,
  limitsOf,
  listModels,
  modelsFileOf,
  providerFrom,
  providerProblem,
  providerView,
  removeSource,
  SOURCE_NAME,
  SOURCE_TEST_MS,
  sourceName,
  testSource,
  type HarnessChoiceCheck,
  type ModelsSetChange,
  type ReachProblem,
  type SourceEnv,
} from './sources.ts';
export { allowGrant, revokeGrant } from './grants.ts';
export { callsOf, compactUsage, foldedRefusal, isMediaRecord, noMediaUsage, noUsage, sentCalls, tookTurn, UsageBook, type UsageBookOptions } from './usage.ts';
export { ConsentHost, harnessChoices, preselectOf, type ConsentCallContext, type ConsentGrants, type ConsentHostOptions, type GrantWho } from './consent.ts';
