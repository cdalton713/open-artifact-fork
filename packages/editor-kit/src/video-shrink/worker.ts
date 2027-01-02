/**
 * The video shrink worker: reads a video (`probe`) or writes it again to a
 * plan (`encode`). Writing falls back three ways: an H.264 encoder that stops
 * answering is tried again on the Baseline profile, an H.264 write that fails
 * early is tried as VP9 (WebM), and a write that fails over its sound is
 * tried without it. Sound skips an AAC encoder that says it works but fails.
 */

import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  canEncodeVideo,
  Conversion,
  CanvasSink,
  EncodedPacketSink,
  getFirstEncodableAudioCodec,
  Input,
  VideoSample,
  VideoSampleSink,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat,
  type AudioCodec,
  type ConversionAudioOptions,
  type InputVideoTrack,
} from 'mediabunny-shrink';
import {
  defaultTracks,
  EncoderSilent,
  fileParts,
  aacBroken,
  installEncoderFixes,
  placeFrame,
  playedCut,
  releaseToneMappers,
  watchForSilence,
  type PlayedCut,
} from '../video-codecs/index.ts';
import { mapToStandardRange } from '../video-codecs/hdr.ts';
import { aspectDifference, hasExtraRows, measureShownSize, repairKeyIndex } from '../video-codecs/packets.ts';
import { attachSound, samplesForEdits } from './sound-export.ts';
import { followPacketTimes } from './decode-sound.ts';
import { movieForDecoding, preparationPulse } from './fragment-stream.ts';
import { movieWindow } from './playback-window.ts';
import { RATE_SAMPLE, variableRate } from './track-clock.ts';
import type { ShrinkCodec, ShrinkPlan, ShrinkProbe } from './plan.ts';
import type { ShrinkAnswer, ShrinkJob, ShrinkSound } from './protocol.ts';

interface ShrinkWorkerScope {
  onmessage: ((event: MessageEvent<ShrinkJob>) => void) | null;
  postMessage(message: ShrinkAnswer, options?: { transfer?: Transferable[] }): void;
}

const scope: ShrinkWorkerScope = self;
const answer = (message: ShrinkAnswer, transfer: Transferable[] = []): void => scope.postMessage(message, { transfer });

/** The encoder took frames and has given nothing back for this long. */
const STALL_MS = 5000;
/** An H.264 write that fails before this much of it is done is tried as VP9. */
const EARLY = 0.1;
const SOUND_RATE = 128_000;

const encoders = installEncoderFixes();
repairKeyIndex(EncodedPacketSink.prototype);

// When a variable-rate clip needs a duplicate, the converter redraws the next
// picture before it reads the preceding one. Keep both canvases available.
const canvases = CanvasSink.prototype.canvases;
CanvasSink.prototype.canvases = function (start, end) {
  if ('_canvasPool' in this && Array.isArray(this._canvasPool) && this._canvasPool.length === 1) this._canvasPool.push(null);
  return canvases.call(this, start, end);
};

function fitOpening(track: InputVideoTrack, plan: ShrinkPlan): (() => void) | null {
  const initial = { width: track.displayWidth, height: track.displayHeight };
  if (plan.fit !== 'contain' || !hasExtraRows(initial, plan)) return null;
  const fit = VideoSample.prototype.drawWithFit;
  VideoSample.prototype.drawWithFit = function (context, options) {
    const frame = { width: this.displayWidth, height: this.displayHeight };
    if (Math.abs(aspectDifference(frame, initial)) > 0.01) return fit.call(this, context, options);
    const width = context.canvas.width;
    this.draw(context, 0, 0, width, width * frame.height / frame.width);
  };
  return () => { VideoSample.prototype.drawWithFit = fit; };
}

/** Whether H.264 is held to the Baseline profile for this job (and, through the page, for the next ones). */
let baseline = false;

const openInput = (file: Blob): Input => new Input({ source: new BlobSource(file), formats: ALL_FORMATS });

const SOUND_FOR: Record<ShrinkCodec, AudioCodec[]> = { avc: ['aac', 'opus'], vp9: ['opus'] };
const SOUND_IN: Record<ShrinkCodec, AudioCodec> = { avc: 'aac', vp9: 'opus' };

/** How the sound goes into a `codec` file: written again, copied as it is, or not at all. */
async function soundOptions(input: Input, codec: ShrinkCodec): Promise<ConversionAudioOptions | null> {
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    if (typeof AudioEncoder !== 'undefined' && (await track.canDecode())) {
      const numberOfChannels = Math.max(1, Math.min(2, track.numberOfChannels));
      const settings = { numberOfChannels, sampleRate: 48_000, bitrate: SOUND_RATE };
      let written = await getFirstEncodableAudioCodec(SOUND_FOR[codec], settings);
      if (written === 'aac' && await aacBroken()) written = await getFirstEncodableAudioCodec(['opus'], settings);
      if (written) return { codec: written, ...settings, forceTranscode: true };
    }
    return track.codec === SOUND_IN[codec] ? {} : null;
  } catch {
    return null;
  }
}

/** The parts of `file` that are played, when `picture` has several edits. */
async function cutOf(file: Blob, input: Input, picture: InputVideoTrack): Promise<PlayedCut | null> {
  const parts = await fileParts(file);
  if (!parts.get(picture.id)) return null;
  const sound = await input.getPrimaryAudioTrack().catch(() => null);
  return playedCut(parts, picture.id, sound?.id ?? null, sound && !parts.has(sound.id) ? await sound.computeDuration() : 0);
}

const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2);

/** The first codec that writes the picture, at the largest of 1080/720/480 short sides it takes. */
async function encodableSizes(width: number, height: number): Promise<{ codec: ShrinkCodec | null; largestShort?: number }> {
  if (typeof VideoEncoder === 'undefined') return { codec: null };
  const short = Math.min(width, height);
  const largest = Math.min(1080, short);
  const sides = [largest, ...[720, 480].filter((side) => side < largest)];
  for (const codec of ['avc', 'vp9'] as const) {
    for (const side of sides) {
      const ok = await canEncodeVideo(codec, { width: even((width * side) / short), height: even((height * side) / short), bitrate: 4_000_000 }).catch(() => false);
      if (ok) return side < largest ? { codec, largestShort: side } : { codec };
    }
  }
  return { codec: null };
}

async function frameTimes(video: InputVideoTrack): Promise<number[]> {
  const times: number[] = [];
  const packets = new EncodedPacketSink(video).packets(undefined, undefined, { metadataOnly: true });
  for await (const frame of packets) {
    times.push(frame.timestamp);
    if (times.length >= RATE_SAMPLE) break;
  }
  return times;
}

async function probe(file: Blob, longest: boolean): Promise<ShrinkProbe> {
  const input = openInput(file);
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) return { width: 0, height: 0, duration: 0, fps: 0, decodable: false, codec: null, sound: false };
    const [decodable, duration, stats, cut, times, soundTrack] = await Promise.all([
      video.canDecode(),
      input.computeDuration(),
      video.computePacketStats(RATE_SAMPLE),
      cutOf(file, input, video),
      frameTimes(video),
      input.getPrimaryAudioTrack().catch(() => null),
    ]);
    const size = (longest && decodable ? await measureShownSize(new EncodedPacketSink(video), new VideoSampleSink(video), duration) : null) ?? { width: video.displayWidth, height: video.displayHeight };
    const { codec, largestShort } = await encodableSizes(size.width, size.height);
    const sound = codec !== null && (await soundOptions(input, codec)) !== null;
    return {
      width: size.width,
      height: size.height,
      duration: cut?.length ?? duration,
      fps: stats.averagePacketRate,
      ...(variableRate(times, stats.averagePacketRate) ? { uneven: true } : {}),
      soundTrack: soundTrack !== null,
      decodable,
      codec,
      ...(largestShort !== undefined ? { largestShort } : {}),
      sound,
    };
  } finally {
    input.dispose();
  }
}

interface Written {
  bytes: ArrayBuffer;
  type: string;
  sound: ShrinkSound;
}

/** State one `encode` job carries across its tries. */
interface Attempt {
  progress: number;
  /** This try wrote the sound again (so a failure may be the sound's). */
  writingSound: boolean;
}

async function writeOnce(file: Blob, plan: ShrinkPlan, codec: ShrinkCodec, withSound: boolean, attempt: Attempt): Promise<Written> {
  const format = codec === 'avc' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat();
  const output = defaultTracks(new Output({ format, target: new BufferTarget() }));
  const input = openInput(file);
  attempt.progress = 0;
  encoders.reset(baseline);
  const { silent, stop } = watchForSilence(encoders, STALL_MS);
  let conversion: Conversion | undefined;
  const restore: { decoder?: (() => void) | null; draw?: (() => void) | null } = {};
  let active = true;
  try {
    const track = await input.getPrimaryAudioTrack().catch(() => null);
    const hadSound = track !== null;
    const sound = withSound && plan.withSound ? await soundOptions(input, codec) : null;
    attempt.writingSound = sound !== null && sound.codec !== undefined;
    const source = await input.getPrimaryVideoTrack();
    const matrix = source ? (await source.getColorSpace().catch(() => null))?.matrix : null;
    encoders.writeColours(matrix === undefined || matrix === null || matrix === 'bt709');
    const sameSize = source !== null && source.displayWidth === plan.width && source.displayHeight === plan.height;
    const cut = source && (await cutOf(file, input, source));
    const take = movieWindow(cut, plan.trim, attempt.writingSound);
    const copied = track && sound && !sound.codec;
    const transcode = sound?.codec ? sound : null;
    if (transcode && track) restore.decoder = await followPacketTimes(track, take.trim);
    if (source) restore.draw = fitOpening(source, plan);
    const tone = source && plan.standardRange
      ? await mapToStandardRange(source, at => new VideoSampleSink(source).getSample(at), file, plan.width, plan.height)
      : null;
    const place = take.picture && placeFrame(take.picture, plan.fps, () => encoders.rewind());
    const stopAt = plan.fps && take.trim?.end !== undefined ? take.trim.end - (take.trim.start ?? 0) : undefined;
    const process = (sample: VideoSample) => {
      if (place) {
        if (!place(sample)) return null;
      } else if (stopAt !== undefined && sample.timestamp >= stopAt) {
        encoders.rewind();
        return null;
      }
      if (tone) return tone(sample);
      if (plan.keyFrameInterval !== undefined && sample.duration === 0) sample.setDuration(1 / 30);
      return sample;
    };
    conversion = await Conversion.init({
      input,
      output,
      trim: take.trim,
      video: (_, index) => index > 1 ? { discard: true } : {
        codec,
        width: plan.width,
        height: plan.height,
        fit: plan.fit ?? 'fill',
        allowRotationMetadata: false,
        bitrate: plan.bitrate,
        forceTranscode: true,
        ...(plan.fps !== undefined ? { frameRate: plan.fps } : {}),
        // A Baseline encode at the source's own size could hand the frames through untouched: the crop makes it redraw them.
        ...(baseline && sameSize ? { crop: { left: 0, top: 0, width: plan.width, height: plan.height } } : {}),
        keyFrameInterval: plan.keyFrameInterval,
        ...(place || tone || stopAt !== undefined || plan.keyFrameInterval !== undefined ? { process } : {}),
      },
      audio: (_, index) => {
        if (index > 1 || !transcode) return { discard: true };
        return take.sound ? { ...transcode, process: samplesForEdits(take.sound) } : transcode;
      },
      tags: {},
      showWarnings: false,
    });
    const made = conversion;
    if (!made.isValid || !made.utilizedTracks.some((track) => track.isVideoTrack())) {
      throw new Error(made.discardedTracks.map((track) => track.reason).join(', ') || 'nothing to write');
    }
    let shown = -1;
    made.onProgress = (progress) => {
      const value = Math.floor(progress * 100) / 100;
      if (!active || value === shown) return;
      shown = value;
      attempt.progress = value;
      answer({ kind: 'progress', value });
    };
    await Promise.race([made.execute(), silent]);
    const bytes = output.target.buffer;
    if (!bytes) throw new Error('the encoder wrote nothing');
    const type = codec === 'avc' ? 'video/mp4' : 'video/webm';
    if (copied && track) {
      const start = plan.trim?.start ?? 0;
      const parts = take.sound ?? [{ from: start, at: 0, length: (plan.trim?.end ?? Infinity) - start }];
      const combined = await attachSound(bytes, track, parts, codec);
      return { bytes: combined ?? bytes, type, sound: combined ? 'kept' : 'dropped' };
    }
    const keptSound = made.utilizedTracks.some((track) => track.isAudioTrack());
    return { bytes, type, sound: !hadSound ? 'none' : keptSound ? 'kept' : 'dropped' };
  } catch (error) {
    encoders.closeAll();
    void conversion?.cancel().catch(() => undefined);
    if (output.state === 'started') void output.cancel().catch(() => undefined);
    throw error;
  } finally {
    active = false;
    restore.draw?.();
    restore.decoder?.();
    stop();
    input.dispose();
  }
}

/** One codec, with the Baseline retry for a stalled H.264 encoder (remembered for later jobs through the page). */
async function writeAs(file: Blob, plan: ShrinkPlan, codec: ShrinkCodec, withSound: boolean, attempt: Attempt): Promise<Written> {
  try {
    return await writeOnce(file, plan, codec, withSound, attempt);
  } catch (error) {
    if (codec !== 'avc' || baseline || !(error instanceof EncoderSilent)) throw error;
    baseline = true;
    return writeOnce(file, plan, codec, withSound, attempt);
  }
}

/** With sound first; a failure (other than a stall) while writing sound is tried again silent. */
async function writeWithSound(file: Blob, plan: ShrinkPlan, codec: ShrinkCodec, attempt: Attempt): Promise<Written> {
  try {
    return await writeAs(file, plan, codec, true, attempt);
  } catch (error) {
    if (!attempt.writingSound || error instanceof EncoderSilent) throw error;
    return writeAs(file, plan, codec, false, attempt);
  }
}

async function vp9Fits(plan: ShrinkPlan): Promise<boolean> {
  const check = canEncodeVideo('vp9', { width: plan.width, height: plan.height, bitrate: plan.bitrate }).catch(() => false);
  return Promise.race([check, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000))]);
}

async function encode(file: Blob, plan: ShrinkPlan): Promise<Written> {
  const attempt: Attempt = { progress: 0, writingSound: false };
  try {
    return await writeWithSound(file, plan, plan.codec, attempt);
  } catch (error) {
    if (plan.codec !== 'avc' || (attempt.progress >= EARLY && !(error instanceof EncoderSilent)) || !(await vp9Fits(plan))) throw error;
    return writeWithSound(file, { ...plan, codec: 'vp9' }, 'vp9', attempt);
  }
}

const failed = (error: unknown): void => answer({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });

const pulse = preparationPulse(() => answer({ kind: 'progress', value: 0 }));

async function handle(job: ShrinkJob): Promise<void> {
  const input = await movieForDecoding(job.file, pulse);
  if (job.kind === 'probe') {
    answer({ kind: 'probed', probe: await probe(input, job.longest === true) });
    return;
  }
  baseline = job.baseline;
  try {
    const written = await encode(input, job.plan);
    answer({ kind: 'encoded', ...written, baseline }, [written.bytes]);
  } finally {
    releaseToneMappers();
  }
}

scope.onmessage = event => void handle(event.data).catch(failed);
