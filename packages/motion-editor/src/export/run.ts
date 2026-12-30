/**
 * Runs the export dialog: one export engine while it is open (the encoder memory outlives it), estimates for the
 * picks, an export with its progress and cancel, the file handed over, and what went wrong said in the page's words.
 */

import { filmBehind } from '../edit-tools/film-behind.ts';
import { videoFlags } from '../host/flags.ts';
import { uiText } from '../i18n/labels.ts';
import { FILM_SHAPES, EXPORT_SETTINGS, hasLargeRecording, roomyDevice, exportProblemRequest, type ExportFormat, type FilmShape } from '@openartifactsai/motion-core';
import {
  EncoderFailure,
  EncoderSilentError,
  ExportCheckError,
  FrameRenderError,
  FrameStallError,
  GifTooLargeError,
  MovMemoryError,
  SourceExportError,
  VideoUnsupportedError,
  createExportEngine,
  exportFilename,
  captionsFile,
  withSubtitles,
  subtitlesText,
  failedProblem,
  isAbortError,
  newEncoderMemory,
  resolveGifPreset,
  type ExportEngine,
  type ExportedFile,
  type ExportProgress,
  type MovChoices,
  type VideoFormat,
  type VideoSettings,
} from '@openartifactsai/motion-export';
import type { FilmSound } from '@openartifactsai/motion-audio';
import { assertMayExport, announce } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { canWriteVideo, chooseMovie, type DiskMovie } from './file-target.ts';
import { askShapeOrRatio, shapesToOffer } from '../ratios/offer.ts';
import { readForFile } from '../reading/reader.ts';
import { isStaleBuildError } from '../app/stale-build.ts';
import { sendAgentRequest } from '../agent/send.ts';
import { filmEngine } from '../engine/engine-context.ts';
import { maybeSession } from '../host/session.ts';
import { selectDuration, useFilm } from '../stores/film.ts';
import { useWorking, agentName } from '../stores/working.ts';
import { formatPlaybackTime } from '../transport/time-format.ts';
import { filmLaidOut } from '../versions/use-strip.ts';
import { exportSourceZip, exportStandalonePage, type CodeInput } from './code-files.ts';
import { deliverFile, downloadInBrowser, exceedsHostLimit, exportDenied, saveRefused, saveWithRetry, type Delivery } from './deliver.ts';
import { frameSelection, selectedWords } from './selection.ts';
import { editorFrameSource, filmFacts, selectionTitle, snapshotSource, type FrameSelection } from './frame-source.ts';
import {
  canMakeSmaller,
  fitVideoOptions,
  formatFileSize,
  recordingDefaults,
  frameRateMeter,
  isMeasured,
  movSmallerWay,
  offeredFormats,
  smallerVideoOptions,
  type ExportFormatId,
  type VideoOptions,
} from './options.ts';
import { scoreMidi } from './score-file.ts';
import { chosenShape, OWN_SHAPE, shapeIdOf } from './shapes.ts';
import {
  OPTIONS_STEP,
  shownVideoOptions,
  useExport,
  type ExportState,
  type FixableProblem,
  type MadeFile,
  type NoEstimate,
  type Progress,
} from './store.ts';
import * as words from './words.ts';

const ESTIMATE_DELAY_MS = 300;
/**
 * How long a video export waits for the sound of the film's clips to be decoded before it goes on without it: as
 * long as reading a clip's file may take, and then some.
 */
export const FOOTAGE_EXPORT_WAIT_MS = 360_000;

/** Which encoder set-up worked last, kept from one dialog to the next. */
const memory = newEncoderMemory();

let engine: Promise<ExportEngine | null> | null = null;
let estimateRun: AbortController | null = null;
let estimateTimer: ReturnType<typeof setTimeout> | undefined;
let exportRun: AbortController | null = null;
/** The save in flight; a later save, a cancel or a close makes its answer moot. */
let saveRun: object | null = null;
/** The made file waiting on its save, which Cancel keeps instead of throwing away. */
let keptForSave: MadeFile | null = null;

let notice: ReturnType<typeof toast.add> | undefined;

function hideNotice(): void {
  if (notice !== undefined) toast.close(notice);
  notice = undefined;
}

function set(patch: Partial<ExportState>): void {
  useExport.setState(patch);
  const { step, collapsed } = useExport.getState();
  if (!collapsed || !patch.step || step.kind === 'running' || step.kind === 'options') return;
  hideNotice();
  if (step.kind === 'failed' && step.denied) {
    closeExport();
    notice = toast.add({ title: step.title, description: step.message, type: 'error' });
    return;
  }
  const needsSave = step.kind === 'unsaved' || (step.kind === 'failed' && step.file !== null);
  const title = step.kind === 'warning' ? words.flashesNear(formatPlaybackTime(step.at))
    : step.kind === 'failed' ? step.title
    : step.kind === 'done' ? (step.held ? words.completedWithErrors(step.filename, step.held.count, step.held.total) : words.exported(step.filename))
    : words.SAVE_DIDNT_GO_THROUGH;
  notice = toast.add({
    title,
    type: step.kind === 'failed' ? 'error' : step.kind === 'done' && !step.held ? 'success' : 'warning',
    actionProps: { children: needsSave ? uiText('Save file') : words.EXPORT, onClick: openExport },
    timeout: 0,
  });
}

export function dismissExport(): void {
  const { background, step } = useExport.getState();
  if (background && (step.kind === 'running' || step.kind === 'warning' || step.kind === 'unsaved' || (step.kind === 'failed' && step.file))) {
    set({ collapsed: true });
  } else if (step.kind !== 'running') {
    closeExport();
  }
}

function selection(): FrameSelection {
  const film = useFilm.getState();
  return film.meta ? frameSelection(film.meta, selectDuration(film), useExport.getState()) : {};
}

export async function saveSubtitles(): Promise<void> {
  const film = useFilm.getState();
  const facts = filmFacts();
  if (!film.meta || !facts) return;
  const choice = selection();
  const subrip = subtitlesText(selectedWords(film.meta, facts.duration, choice));
  if (!subrip) return;
  try {
    const file = await captionsFile(selectionTitle(facts.title, choice.excerpt?.number), [{ subrip }]);
    await deliverFile(file, maybeSession()?.downloads ?? null);
    toast.add({ title: words.exported(file.filename) });
  } catch (error) {
    toast.add({
      title: uiText('Could not save subtitles'),
      description: error instanceof Error ? error.message : words.EXPORT_FAILED,
      type: 'error',
    });
  }
}

let sourceKey = '';
function exportEngine(): Promise<ExportEngine | null> {
  const choice = selection();
  const key = JSON.stringify(choice);
  if (engine && sourceKey !== key) {
    void engine.then((old) => old?.dispose());
    engine = null;
  }
  sourceKey = key;
  engine ??= (async () => {
    const film = filmEngine();
    if (film === null) return null;
    const raster = await import('virtual:motion-raster-frame');
    return createExportEngine({ source: editorFrameSource(film, choice), rasterScript: raster.default, memory });
  })();
  return engine;
}

const videoSettings = (options: VideoOptions): VideoSettings => ({
  streaming: useExport.getState().disk,
  height: options.height,
  fps: options.fps,
  quality: options.quality,
  supersample: options.supersample,
});

/** A MOV takes the video's resolution, rate and supersampling; it has no quality to pick. */
const movChoices = (options: VideoOptions): MovChoices => ({ height: options.height, fps: options.fps, supersample: options.supersample });

const audible = (sound: FilmSound): boolean =>
  sound.score.sounds.length > 0 || (sound.speech?.clips.length ?? 0) > 0 || (sound.footage?.pieces.length ?? 0) > 0;

function stopEstimate(): void {
  clearTimeout(estimateTimer);
  estimateRun?.abort();
  estimateRun = null;
}

const noEstimate = (error: unknown): NoEstimate =>
  error instanceof VideoUnsupportedError
    ? 'unsupported'
    : error instanceof FrameRenderError
      ? 'film'
      : error instanceof FrameStallError
        ? 'slow'
        : 'failed';

async function estimateNow(run: AbortController): Promise<void> {
  const { format, video, gif } = useExport.getState();
  const shown = shownVideoOptions(useExport.getState());
  const exporter = await exportEngine();
  if (exporter === null || run.signal.aborted || !isMeasured(format)) return;
  try {
    const estimate =
      format === 'video'
        ? await exporter.estimateVideo(videoSettings(shown), run.signal)
        : format === 'mov'
          ? await exporter.estimateMov(movChoices(video), run.signal)
          : await exporter.estimateGif(gif, run.signal);
    if (run.signal.aborted) return;
    set({
      estimate:
        estimate === null ? (format === 'video' ? { kind: 'missing', why: 'unsupported' } : { kind: 'none' }) : { kind: 'ready', estimate },
    });
  } catch (error) {
    if (run.signal.aborted || isAbortError(error)) return;
    set({ estimate: { kind: 'missing', why: noEstimate(error) } });
  }
}

/** Estimates the picks a moment after they settle; the film's own shape only, and never during an export. */
export function scheduleEstimate(): void {
  stopEstimate();
  const state = useExport.getState();
  if (!state.open || state.step.kind !== 'options' || state.shape.kind !== 'own' || !isMeasured(state.format) || filmFacts() === null) {
    set({ estimate: { kind: 'none' } });
    return;
  }
  if (state.format === 'video' && state.videoAvailable === false) {
    set({ estimate: { kind: 'missing', why: 'unsupported' } });
    return;
  }
  set({ estimate: { kind: 'busy' } });
  const run = new AbortController();
  estimateRun = run;
  estimateTimer = setTimeout(() => void estimateNow(run), ESTIMATE_DELAY_MS);
}

function openingOptions(state: ExportState, format: ExportFormatId, fullHD: boolean): VideoOptions {
  const { film } = useFilm.getState();
  if (state.videoPicked || !film) return state.video;
  return recordingDefaults(state.video, {
    large: hasLargeRecording(film),
    fullHD,
    format,
    seconds: filmFacts()?.duration ?? Infinity,
    budget: EXPORT_SETTINGS.maxMb * 1024 * 1024,
    touch: matchMedia('(pointer: coarse)').matches,
  });
}

let dialogNumber = 0;
async function checkVideo(): Promise<void> {
  const number = ++dialogNumber;
  const exporter = await exportEngine();
  const { video } = useExport.getState();
  // Asked at 1080p first: a browser that only manages 720p still exports, at 720p.
  const formatAt = (height: VideoOptions['height']): Promise<VideoFormat | null> =>
    exporter === null || filmFacts() === null
      ? Promise.resolve(null)
      : exporter.videoFormat(videoSettings({ ...video, height })).catch(() => null);
  const full = await formatAt(1080);
  const format = full ?? (await formatAt(720));
  const fourK = full !== null && canWriteVideo() && (await formatAt(2160)) !== null;
  const state = useExport.getState();
  if (!state.open || number !== dialogNumber || state.step.kind !== 'options') return;
  set({
    fourK,
    videoAvailable: format !== null,
    videoOnly720: full === null && format !== null,
    video: openingOptions(state, state.format, full !== null),
  });
  scheduleEstimate();
}

export function openExport(): void {
  if (maybeSession()?.downloads?.allowed === false || maybeSession()?.inline) return;
  hideNotice();
  if (useExport.getState().open) {
    set({ collapsed: false });
    return;
  }
  const facts = filmFacts();
  const { video, format } = useExport.getState();
  set({
    open: true,
    scene: null,
    disk: canWriteVideo() && (facts?.duration ?? 0) >= EXPORT_SETTINGS.diskFromS,
    fourK: false,
    captions: useFilm.getState().meta?.captionsOff ? 'off' : 'picture',
    step: OPTIONS_STEP,
    videoAvailable: null,
    estimate: { kind: 'none' },
    ...(offeredFormats().includes(format) ? {} : { format: 'video' as const }),
    ...(filmLaidOut() ? { shape: OWN_SHAPE } : {}),
    ...(facts !== null ? { video: fitVideoOptions(video.height === 2160 ? { ...video, height: 1080 } : video, facts.fps) } : {}),
  });
  void checkVideo();
}

export function closeExport(): void {
  hideNotice();
  stopEstimate();
  exportRun?.abort();
  exportRun = null;
  saveRun = null;
  const current = engine;
  engine = null;
  void current?.then((exporter) => exporter?.dispose());
  set({ open: false, step: OPTIONS_STEP, collapsed: false, background: false });
}

/** Changes the picks and estimates again. */
export function pick(patch: Partial<Pick<ExportState, 'format' | 'video' | 'gif' | 'shape' | 'scene' | 'captions' | 'disk'>>): void {
  const state = useExport.getState();
  const { video, format } = state;
  const resetHeight = video.height === 2160 && (patch.disk === false || patch.captions === 'track' || (patch.format ?? format) !== 'video');
  set({
    ...patch,
    ...(patch.video ? { videoPicked: true } : patch.format ? {
      video: openingOptions(state, patch.format, state.videoAvailable === true && !state.videoOnly720),
    } : {}),
    ...(patch.captions === 'track' ? { disk: false } : {}),
    ...(patch.disk ? { captions: useExport.getState().captions === 'track' ? 'picture' : useExport.getState().captions } : {}),
    ...(resetHeight ? { video: { ...video, height: 1080 } } : {}),
  });
  scheduleEstimate();
}

/** Asks the agent for the film in the shape picked, and closes the dialog. */
export function makeShape(shape: FilmShape): void {
  askShapeOrRatio(shape);
  closeExport();
}

export function useSmallerSettings(): void {
  const facts = filmFacts();
  if (facts === null) return;
  set({ step: OPTIONS_STEP, format: 'video', videoPicked: true, video: smallerVideoOptions(useExport.getState().video, facts.fps) });
  scheduleEstimate();
}

export function backToOptions(): void {
  set({ step: OPTIONS_STEP, collapsed: false, background: false });
  scheduleEstimate();
}

/** Stops the export; a file already made and being saved is kept, to save again or download. */
export function cancelExport(): void {
  const { step } = useExport.getState();
  if (step.kind === 'running' && step.progress.phase === 'save' && keptForSave !== null && !maybeSession()?.downloads?.browser) {
    saveRun = null;
    exportRun = null;
    set({ step: { kind: 'unsaved', format: step.format, made: keptForSave, saving: false } });
    return;
  }
  exportRun?.abort();
}

export async function askToFix(fix: FixableProblem): Promise<void> {
  await sendAgentRequest(exportProblemRequest(fix.problem, fix.format, useFilm.getState().clock));
}

export function downloadInstead(file: ExportedFile): void {
  const step = useExport.getState().step;
  if (step.kind !== 'failed' || step.denied || step.file !== file || maybeSession()?.downloads?.allowed === false) return;
  finish(step.format, { file, held: null, fix: null, leftOut: { fonts: [], files: [] } }, downloadInBrowser(file));
}

/** The kept file, through the browser's own downloads. */
export function downloadKept(): void {
  const { step } = useExport.getState();
  if (step.kind !== 'unsaved' || maybeSession()?.downloads?.browser) return;
  saveRun = null;
  finish(step.format, step.made, downloadInBrowser(step.made.file));
}

/** Asks the host to save the kept file again. */
export function saveKeptAgain(): void {
  const { step } = useExport.getState();
  if (step.kind !== 'unsaved' || step.saving) return;
  set({ step: { ...step, saving: true } });
  void save(step.format, step.made, () =>
    useExport.setState((state) => (state.step.kind === 'unsaved' ? { step: { ...state.step, saving: false } } : {})),
  );
}

/**
 * Says the file is out: a toast, and the dialog closes. It stays open on what is left to tell (frames that failed and
 * repeat, a problem the agent may fix, files a ZIP left out).
 */
let suggested = false;
function otherRatio(format: ExportFormatId) {
  const film = filmFacts();
  const role = useWorking.getState();
  if (
    !videoFlags().ratios ||
    suggested ||
    !film ||
    !isMeasured(format) ||
    !role.canAsk ||
    !role.available ||
    role.activity === 'working'
  )
    return null;
  const alt = shapeIdOf(film) === 'wide' ? 'vertical' : 'wide';
  if (!shapesToOffer([alt]).length) return null;
  const current = useFilm.getState().film;
  suggested = true;
  return {
    children: words.makeShapeLabel(alt, FILM_SHAPES[alt].ratio),
    onClick: () => {
      if (useFilm.getState().film === current && shapesToOffer([alt]).length) askShapeOrRatio(FILM_SHAPES[alt]);
    },
  };
}

function finish(format: ExportFormatId, made: MadeFile, delivery: Delivery): void {
  const { file, held, fix, leftOut } = made;
  if (made.voiceLost)
    toast.add({ title: uiText('Some narration could not be decoded. The affected lines are silent.'), type: 'warning', timeout: 0 });
  if (made.clipsSilent === true) toast.add({ title: words.FOOTAGE_SOUND_LOST, type: 'warning', timeout: 0 });
  if (held !== null || fix !== null || leftOut.fonts.length > 0 || leftOut.files.length > 0) {
    set({ step: { kind: 'done', format, filename: file.filename, delivery, held, fix, leftOut } });
    return;
  }
  const offer = otherRatio(format);
  const savedTo = delivery.to === 'host' ? delivery.savedTo : null;
  toast.add({
    title: savedTo !== null ? words.exportedTo(savedTo) : words.exported(file.filename),
    ...(offer ? { actionProps: offer } : {}),
    ...(delivery.to === 'browser' ? { description: words.SAVED_BY_BROWSER } : {}),
  });
  closeExport();
}

/**
 * Saves a made file through the host (asking twice when the first went unanswered). A refusal fails the export, with
 * the browser download offered where the host allows it; any other failure keeps the file to save again.
 */
async function save(format: ExportFormatId, made: MadeFile, settled: () => void): Promise<void> {
  const token = {};
  saveRun = token;
  const current = (): boolean => saveRun === token && useExport.getState().open;
  const downloads = maybeSession()?.downloads ?? null;
  let delivery: Delivery;
  try {
    delivery = await saveWithRetry(() => deliverFile(made.file, downloads), current);
  } catch (error) {
    if (!current()) return;
    saveRun = null;
    if (downloads?.browser || saveRefused(error)) {
      const denied = exportDenied(error);
      const message = exceedsHostLimit(error) ? words.tooLargeHere(formatFileSize(made.file.blob.size))
        : error instanceof Error && error.message !== '' ? error.message : denied ? '' : words.EXPORT_FAILED;
      set({
        step: {
          kind: 'failed',
          format,
          denied,
          title: denied ? words.EXPORT_DENIED : words.notSaved(format),
          message,
          fix: null,
          smaller: false,
          file: denied || downloads?.browser === true ? null : made.file,
        },
      });
    } else {
      set({ step: { kind: 'unsaved', format, made, saving: false } });
    }
    return;
  } finally {
    settled();
  }
  if (!current()) return;
  saveRun = null;
  finish(format, made, delivery);
}

function progressOf(update: ExportProgress | { phase: 'files'; done: number; total: number }): Progress {
  return { phase: update.phase, done: update.done, total: update.total, ...('again' in update && update.again === true ? { again: true } : {}) };
}

function plannedFormat(format: 'video' | 'gif' | 'mov', options: VideoOptions, preset: ExportState['gif']): ExportFormat {
  if (format === 'video' || format === 'mov') return { kind: 'video', height: options.height, fps: options.fps };
  const gif = resolveGifPreset(preset);
  return { kind: 'gif', shortSide: gif.shortSide, delayCs: gif.delayCs };
}

interface Failure {
  denied?: boolean;
  title: string;
  message: string;
  fix: FixableProblem | null;
  smaller: boolean;
}

/** How a MOV too big for this browser could come out smaller. */
function movWayOut(state: ExportState): string {
  const film = filmFacts();
  return film === null ? words.MOV_SMALLER_SHORT : movSmallerWay(state.video, film);
}

function failure(error: unknown, format: ExportFormatId, state: ExportState): Failure {
  const fps = filmFacts()?.fps ?? state.video.fps;
  const smaller = format === 'video' && canMakeSmaller(state.video, fps);
  const title = words.notSaved(format);
  if (exportDenied(error)) {
    return { denied: true, title: words.EXPORT_DENIED, message: error instanceof Error ? error.message : '', fix: null, smaller: false };
  }
  if (isStaleBuildError(error)) return { title, message: words.RELOAD_TO_EXPORT, fix: null, smaller: false };
  if (error instanceof GifTooLargeError)
    return { title, message: `${words.gifOverLimit(Math.floor(error.maxBytes / 1_048_576))} ${words.TRY_SMALL}`, fix: null, smaller: false };
  if (error instanceof MovMemoryError) return { title: error.message, message: movWayOut(state), fix: null, smaller: false };
  if (error instanceof VideoUnsupportedError) return { title, message: words.NO_VIDEO_HERE, fix: null, smaller: false };
  if (error instanceof ExportCheckError && error.code === 'no_film') return { title, message: error.message === words.EXPORT_CHANGED ? words.EXPORT_CHANGED : words.NOT_READY, fix: null, smaller: false };
  if (error instanceof SourceExportError)
    return { title, message: error.limit ? words.sourceLimit(error.limit) : error.message, fix: null, smaller: false };
  if (format === 'zip' || format === 'html') return { title, message: words.CODE_FAILED, fix: null, smaller: false };
  const problem = failedProblem(error);
  if (problem !== null && problem.kind === 'failed' && isMeasured(format)) {
    const message = `${words.frameFailedAt(formatPlaybackTime(problem.t))} ${words.askForFix(agentName())}`;
    return { title: words.EXPORT_INCOMPLETE, message, fix: { problem, format: plannedFormat(format, state.video, state.gif) }, smaller: false };
  }
  // The encoder ran out of room or stopped answering: a smaller file is the likeliest way past it.
  const encoder = error instanceof EncoderFailure || error instanceof EncoderSilentError;
  const message = error instanceof Error && error.message !== '' ? error.message : words.EXPORT_FAILED;
  return { title, message: encoder && smaller ? `${message} ${words.REDUCE_HELP}` : message, fix: null, smaller: encoder && smaller };
}

function codeInput(signal: AbortSignal, onProgress: (done: number, total: number) => void): CodeInput | null {
  const facts = filmFacts();
  const { film, records, meta } = useFilm.getState();
  const stage = filmEngine();
  if (facts === null || film === null || meta === null || stage === null) return null;
  return {
    film,
    records,
    facts,
    background: meta.background[0],
    sounds: audible(stage.sound.sound),
    midi: scoreMidi(facts.title),
    signal,
    onProgress,
  };
}

async function produce(
  format: ExportFormatId,
  state: ExportState,
  signal: AbortSignal,
  report: (progress: Progress) => void,
  destination?: DiskMovie,
  transcript?: () => string,
) {
  const onProgress = (update: ExportProgress): void => report(progressOf(update));
  switch (format) {
    case 'video':
    case 'gif':
    case 'mov': {
      const initial = useFilm.getState().film;
      // A GIF has no sound; a video or MOV waits for the clips' sound, and goes on without it if it doesn't come.
      const stage = filmEngine();
      let clipsSilent = false;
      let voiceLost = false;
      if (format !== 'gif' && stage !== null) {
        if (stage.footage === 'coming') report({ phase: 'loading', done: 0, total: 0 });
        const [footage, voice] = await Promise.all([
          stage.whenFootageSettled(FOOTAGE_EXPORT_WAIT_MS, signal),
          stage.voiceReady(signal, FOOTAGE_EXPORT_WAIT_MS),
        ]);
        voiceLost = !voice;
        if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
        clipsSilent = footage === 'coming' || footage === 'lost';
      }
      const current = useFilm.getState();
      const samples =
        format === 'video' && state.captions === 'track' && current.meta
          ? selectedWords(current.meta, selectDuration(current), selection())
          : [];
      const run = { onProgress, signal, ...(destination ? { destination } : {}) };
      if (initial !== current.film) throw new ExportCheckError(words.EXPORT_CHANGED, 'no_film');
      const copy = stage && !maybeSession()?.inline && EXPORT_SETTINGS.background && videoFlags().backgroundExport && roomyDevice() && !filmBehind()
        ? await snapshotSource(stage, selection(), signal)
        : null;
      const encode = async () => {
        let detached: ExportEngine | undefined;
        try {
          signal.throwIfAborted();
          if (copy) {
            const raster = await import('virtual:motion-raster-frame');
            signal.throwIfAborted();
            detached = createExportEngine({ source: copy.source, rasterScript: raster.default, memory });
            set({ background: true, collapsed: true });
            announce(uiText('Keep this tab open.'));
          }
          const exporter = detached ?? await exportEngine();
          if (!exporter) throw new ExportCheckError(words.NOT_READY, 'no_film');
          signal.throwIfAborted();
          if (format === 'gif') return await exporter.exportGif(state.gif, run);
          if (format === 'mov') return await exporter.exportMov(movChoices(state.video), run);
          return await exporter.exportVideo(videoSettings(shownVideoOptions(state)), run);
        } finally {
          detached?.dispose();
          copy?.release();
        }
      };
      const result = await encode();
      return {
        file: samples.length ? { ...result, blob: await withSubtitles(result.blob, samples) } : result,
        ...(result.flashAt === undefined ? {} : { flashAt: result.flashAt }),
        held: result.held.count > 0 ? result.held : null,
        fix: result.problem === null ? null : { problem: result.problem, format: result.format },
        leftOut: { fonts: [], files: [] },
        ...(clipsSilent ? { clipsSilent } : {}),
        ...(voiceLost ? { voiceLost } : {}),
      };
    }
    case 'zip':
    case 'html': {
      const revision = useFilm.getState().revision;
      const checkSource = (): void => {
        signal.throwIfAborted();
        if (useFilm.getState().revision !== revision) throw new SourceExportError(words.CODE_CHANGED, 'unreadable');
      };
      const stage = filmEngine();
      report({ phase: 'loading', done: 0, total: 0 });
      if (stage) await Promise.all([stage.whenFootageSettled(FOOTAGE_EXPORT_WAIT_MS, signal), stage.voiceReady(signal, FOOTAGE_EXPORT_WAIT_MS)]);
      signal.throwIfAborted();
      if (transcript) await readForFile(signal);
      checkSource();
      const input = codeInput(signal, (done, total) => report({ phase: 'files', done, total }));
      if (input && transcript) input.transcript = transcript();
      if (input === null) throw new ExportCheckError(words.NOT_READY, 'no_film');
      report({ phase: 'files', done: 0, total: 0 });
      if (format === 'html') {
        const file = await exportStandalonePage(input);
        checkSource();
        return { file, held: null, fix: null, leftOut: { fonts: [], files: [] } };
      }
      const zip = await exportSourceZip(input);
      checkSource();
      return { file: zip, held: null, fix: null, leftOut: { fonts: zip.folder.fontsLeftOut, files: zip.folder.filesLeftOut } };
    }
    default: {
      const never: never = format;
      return never;
    }
  }
}

/** Starts the export picked. How long it may take is said under the picks, so it starts at once. */
export async function startExport(transcript?: () => string): Promise<void> {
  const state = useExport.getState();
  if (!state.open || exportRun || saveRun || state.step.kind === 'running') return;
  const own = filmFacts();
  if (own !== null && state.shape.kind !== 'own') {
    const shape = chosenShape(state.shape, own);
    if (shape !== null && shape !== 'unusable') makeShape(shape);
    return;
  }
  const { format } = state;
  stopEstimate();
  const run = new AbortController();
  exportRun = run;
  const rate = frameRateMeter();
  let restarted = false;
  const report = (update: Progress): void => {
    if (exportRun !== run) return;
    if (update.again === true) {
      restarted = true;
      announce(words.RESTARTED_ANOTHER_WAY);
    }
    const progress: Progress = restarted ? { ...update, restarted: true } : update;
    // While the frames are drawn, how many a second: how fast this computer makes this film.
    const shown = progress.phase === 'frames' ? { ...progress, fps: rate(progress.done, performance.now()) } : progress;
    set({ step: { kind: 'running', format, progress: shown } });
  };
  report({ phase: null, done: 0, total: 0 });
  let disk: DiskMovie | undefined;
  let choosing = false;
  try {
    await assertMayExport(maybeSession()?.downloads);
    if (run.signal.aborted || exportRun !== run) return;
    if (format === 'video' && state.disk) {
      const title = selectionTitle(own?.title ?? uiText('Video'), state.scene ?? undefined);
      const name = exportFilename(title, 'mp4');
      const conflict = useFilm.getState().film?.assets.some((asset) => asset.name.toLowerCase() === name.toLowerCase());
      choosing = true;
      disk = await chooseMovie(conflict ? exportFilename(title + ' export', 'mp4') : name);
      choosing = false;
      run.signal.throwIfAborted();
    }
    const made: MadeFile = await produce(format, state, run.signal, report, disk, transcript);
    if (made.flashAt !== undefined && !run.signal.aborted) {
      const at = made.flashAt;
      await new Promise<void>((accept) => {
        const finish = (): void => {
          run.signal.removeEventListener('abort', finish);
          accept();
        };
        run.signal.addEventListener('abort', finish, { once: true });
        set({ step: { kind: 'warning', format, at, approve: finish } });
      });
    }
    if (run.signal.aborted) throw new DOMException('cancelled', 'AbortError');
    report({ phase: 'save', done: 0, total: 0 });
    if (disk) {
      // Writing a destination bypasses the regular download, so recheck sharing
      // after a long encode, before the temporary file becomes the saved movie.
      await assertMayExport(maybeSession()?.downloads);
      run.signal.throwIfAborted();
      await disk.commit();
      if (exportRun === run) finish(format, { ...made, file: { ...made.file, filename: disk.name } }, { to: 'host', savedTo: disk.name });
      return;
    }
    keptForSave = made;
    await save(format, made, () => {
      keptForSave = null;
    });
  } catch (error) {
    if (exportRun !== run) return;
    if (run.signal.aborted || isAbortError(error)) {
      if (useExport.getState().collapsed) closeExport();
      else backToOptions();
      return;
    }
    if (
      state.disk &&
      format === 'video' &&
      !saveRefused(error) &&
      !(error instanceof FrameRenderError) &&
      !(error instanceof EncoderFailure) &&
      !(error instanceof VideoUnsupportedError)
    ) {
      set({ disk: false, video: state.video.height === 2160 ? { ...state.video, height: 1080 } : state.video });
      set({
        step: {
          kind: 'failed',
          format,
          title: choosing ? words.SAVE_WINDOW_FAILED : words.DISK_WRITE_FAILED,
          message: '',
          file: null,
          fix: null,
          smaller: false,
        },
      });
    } else set({ step: { kind: 'failed', format, ...failure(error, format, state), file: null } });
  } finally {
    await disk?.discard();
    if (exportRun === run) exportRun = null;
  }
}
