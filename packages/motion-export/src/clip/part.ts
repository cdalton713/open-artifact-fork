/**
 * A part of a video file the person picked, read and converted so it can be stored with a film: an MP4 with sound,
 * small enough for the upload limit (`videoEncodePlan` sizes it; a file still too large is made again smaller).
 * The page runs these in a worker (`./worker.ts`), so the file's demuxers stay out of the page.
 */

import { ALL_FORMATS, BlobSource, Conversion, Input, type ConversionAudioOptions } from 'mediabunny';
import {
  EncoderSilent, defaultTracks, firstAudioCodec, installCodecFixes, longestShownSize,
  placeFrame, placeSound, releaseToneMappers, standardRangeStep, watchForSilence,
} from '@openartifactsai/editor-kit/video-codecs';
import { VIDEO_ENCODE_AUDIO_BITRATE, looksLikeVideoFile, type RecordingEncoding, type VideoEncodePlan } from '@openartifactsai/motion-core';
import { supportsEncoderAttempt } from '../video/attempts.ts';
import { encodePart, encodeRecording, prepareConversion, probeClipEncoder, type PartEncoder, type PartEncoding } from './codec-fallback.ts';
import { replaceVoice } from './voice-media.ts';
import { createMp4Output, withoutResizableArrayBuffers } from '../video/output.ts';
import { VideoPartError, type VideoFileFacts, type VideoPart } from './problem.ts';
import { CADENCE_SAMPLES, copySelectedSound, movieCut, selectionWindow, unevenFrames } from './part-clock.ts';
import { sampleClock, soundClock } from './sound-clock.ts';

const HEAD_BYTES = 16;

/** An encoder that took frames and gave nothing back for this long is given up on. */
const SILENT_MS = 5000;

/**
 * Reads a file's length and frame; throws a {@link VideoPartError} for one that is not a video this browser reads.
 * With `longest`, the frame is the size the clip shows longest.
 */
export async function readVideoFile(file: Blob, longest = false): Promise<VideoFileFacts> {
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  if (!looksLikeVideoFile(head)) throw new VideoPartError('not-video');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (video === null) throw new VideoPartError('not-video');
    if (!(await video.canDecode())) throw new VideoPartError('unreadable');
    const [cut, rawDuration, stats, audio] = await Promise.all([
      movieCut(file, input, video),
      input.computeDuration(),
      video.computePacketStats(CADENCE_SAMPLES).catch(() => null),
      input.getPrimaryAudioTrack(),
    ]);
    const duration = cut?.length ?? rawDuration;
    if (!(duration > 0) || !(video.displayWidth > 0 && video.displayHeight > 0)) throw new VideoPartError('unreadable');
    const size = (longest ? await longestShownSize(video, rawDuration) : null) ?? { width: video.displayWidth, height: video.displayHeight };
    const uneven = stats && await unevenFrames(video, stats.averagePacketRate).catch(() => false);
    installCodecFixes();
    const capability = await probeClipEncoder(size, (plan) => canConvertVideo(plan, plan.codec));
    const sound = capability.encoder && audio && await partSound(input, { codec: capability.encoder, audioBitrate: VIDEO_ENCODE_AUDIO_BITRATE });
    return {
      ...capability,
      duration,
      width: size.width,
      height: size.height,
      fps: stats !== null && stats.averagePacketRate > 0 ? stats.averagePacketRate : null,
      ...(uneven ? { uneven: true } : {}),
      avc: video.codec === 'avc',
      soundTrack: audio !== null,
      hasSound: !!sound,
    };
  } catch (error) {
    throw error instanceof VideoPartError ? error : new VideoPartError('unreadable', error);
  } finally {
    input.dispose();
  }
}

/** Check the exact settings that the MP4 conversion will use, with a bounded wait for the encoder. */
export function canConvertVideo(plan: VideoEncodePlan, codec: PartEncoding['codec'] = 'avc', signal?: AbortSignal): Promise<boolean> {
  const options = { frameRate: plan.fps, bitrateMode: 'variable' as const };
  return supportsEncoderAttempt(
    { width: plan.width, height: plan.height, videoBitrate: plan.bitrate, format: { videoCodec: codec } },
    options,
    signal,
  );
}

export interface VideoPartOptions {
  forText?: boolean;
  avcOnly?: boolean;
  recording?: RecordingEncoding;
  replacement?: Blob;
  /** The part, in the file's seconds. */
  start: number;
  end: number;
  facts: VideoFileFacts;
  /** 0–1 through the conversion; a smaller try starts again from 0. */
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

/** What one conversion carries across its tries. */
interface Tries {
  /** H.264 is written on the Baseline profile (after an encoder went silent on a higher one). */
  baseline: boolean;
  /** The last try wrote the sound again, so its failure may have been the sound's. */
  writingSound: boolean;
}

/** How the sound goes into the part: written again, copied from a compatible track, or left out. */
async function partSound(input: Input, plan: Pick<PartEncoding, 'audioBitrate' | 'codec'>): Promise<ConversionAudioOptions | null> {
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    if (typeof AudioEncoder !== 'undefined' && (await track.canDecode())) {
      const numberOfChannels = Math.max(1, Math.min(2, track.numberOfChannels));
      const codec = await firstAudioCodec(plan.codec === 'avc' ? ['aac', 'opus'] : ['opus'], { numberOfChannels, sampleRate: 48_000, bitrate: plan.audioBitrate }, 'settle');
      if (codec) return { codec, numberOfChannels, sampleRate: 48_000, bitrate: plan.audioBitrate, forceTranscode: true };
    }
    return track.codec === (plan.codec === 'avc' ? 'aac' : 'opus') ? {} : null;
  } catch {
    return null;
  }
}

async function convertOnce(file: Blob, options: VideoPartOptions, plan: PartEncoding, report: (progress: number) => void, withSound: boolean, tries: Tries): Promise<VideoPart> {
  const encoders = installCodecFixes();
  const baseline = plan.codec === 'avc' && tries.baseline;
  encoders.reset(baseline);
  tries.writingSound = false;
  const { silent, stop } = watchForSilence(encoders, SILENT_MS);
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const mp4 = createMp4Output();
  let conversion: Conversion | undefined;
  let active = true;
  try {
    const sound = withSound && plan.audioBitrate > 0 && options.facts.hasSound ? await partSound(input, plan) : null;
    tries.writingSound = sound?.codec !== undefined;
    const video = await input.getPrimaryVideoTrack();
    const matrix = video ? (await video.getColorSpace().catch(() => null))?.matrix : null;
    encoders.writeColours(matrix === undefined || matrix === null || matrix === 'bt709');
    const toStandard = video ? await standardRangeStep(video, file, plan.width, plan.height) : null;
    const sameSize = video !== null && video.displayWidth === plan.width && video.displayHeight === plan.height;
    defaultTracks(mp4.output);
    const cut = video && await movieCut(file, input, video);
    const window = cut && selectionWindow(cut, options.start, options.end, tries.writingSound);
    const move = window && placeFrame(window.picture, plan.fps, () => encoders.rewind());
    const copy = !!(window && sound && !sound.codec && window.sound.length > 0);
    const trim = window?.trim ?? { start: options.start, end: options.end };
    const audio: ConversionAudioOptions = !sound || copy || window?.sound.length === 0 ? { discard: true } : sound;
    if (audio.codec) {
      const track = await input.getPrimaryAudioTrack();
      const limit = performance.now() + 5000;
      const clock = track && await soundClock(track, trim.start, trim.end, () => performance.now() < limit).catch(() => null);
      const at = sampleClock(clock, trim.start);
      const slice = window && placeSound(window.sound);
      if (clock?.rests.length || slice) audio.process = (sample) => {
        sample.setTimestamp(at(sample.timestamp, sample.duration));
        return slice ? slice(sample) : sample;
      };
    }
    const preparing = withoutResizableArrayBuffers(() =>
      Conversion.init({
        input,
        output: mp4.output,
        tracks: 'primary',
        trim,
        composable: !!copy,
        video: {
          codec: plan.codec,
          width: plan.width,
          height: plan.height,
          fit: 'contain',
          allowRotationMetadata: false,
          bitrate: plan.bitrate,
          ...(plan.keyFrameSeconds ? { keyFrameInterval: plan.keyFrameSeconds } : { frameRate: plan.fps }),
          forceTranscode: true,
          ...(baseline && sameSize ? { crop: { left: 0, top: 0, width: plan.width, height: plan.height } } : {}),
          process(frame) {
            if (plan.keyFrameSeconds && frame.duration === 0) frame.setDuration(1 / 30);
            if (move && move(frame) === null) return null;
            if (frame.timestamp >= options.end - options.start) {
              encoders.rewind();
              return null;
            }
            return toStandard ? toStandard(frame) : frame;
          },
        },
        audio,
        showWarnings: false,
      }),
    );
    const made = await prepareConversion(preparing, silent);
    conversion = made;
    options.signal?.throwIfAborted();
    if (!made.isValid || !made.utilizedTracks.some((track) => track.isVideoTrack())) throw new VideoPartError('no-encoder');
    // Cancellation is asynchronous. A late event from this pass must not move a subsequent pass's progress.
    made.onProgress = (progress) => {
      if (active) report(progress);
    };
    const abort = (): void => void made.cancel();
    options.signal?.addEventListener('abort', abort, { once: true });
    try {
      const write = async (): Promise<void> => {
        if (!copy || !window) return made.execute();
        const copyPackets = await copySelectedSound(input, mp4.output, window.sound);
        await mp4.output.start();
        await Promise.all([made.execute(), copyPackets()]);
        await mp4.output.finalize();
      };
      await Promise.race([write(), silent]);
    } finally {
      options.signal?.removeEventListener('abort', abort);
    }
    options.signal?.throwIfAborted();
    const bytes = mp4.file();
    if (bytes === null) throw new VideoPartError('failed');
    return { bytes, width: plan.width, height: plan.height, sound: !!copy || (sound !== null && made.utilizedTracks.some((track) => track.isAudioTrack())) };
  } catch (error) {
    encoders.closeAll();
    void conversion?.cancel().catch(() => undefined);
    throw error;
  } finally {
    active = false;
    stop();
    input.dispose();
  }
}

/** One try at a size: again on Baseline when the encoder went silent, again without the sound when the sound failed. */
async function convertTry(file: Blob, options: VideoPartOptions, plan: PartEncoding, tries: Tries, report: (progress: number) => void): Promise<VideoPart> {
  const onProfile = async (withSound: boolean): Promise<VideoPart> => {
    try {
      return await convertOnce(file, options, plan, report, withSound, tries);
    } catch (error) {
      options.signal?.throwIfAborted();
      if (plan.codec !== 'avc' || tries.baseline || !(error instanceof EncoderSilent)) throw error;
      tries.baseline = true;
      return convertOnce(file, options, plan, report, withSound, tries);
    }
  };
  try {
    return await onProfile(true);
  } catch (error) {
    if (!tries.writingSound || error instanceof EncoderSilent) throw error;
    options.signal?.throwIfAborted();
    return onProfile(false);
  } finally {
    releaseToneMappers();
  }
}

/**
 * Converts the part `start`–`end` of `file`: smaller at each try while the result is over the upload limit. Throws a
 * {@link VideoPartError}, or the abort reason once `signal` aborts.
 */
export async function convertVideoPart(file: Blob, options: VideoPartOptions): Promise<VideoPart> {
  options.signal?.throwIfAborted();
  if (options.facts.encoder === null || (options.avcOnly && options.facts.encoder === 'vp9')) throw new VideoPartError('no-encoder');
  // The support query must also see the wrapper that recognises Baseline-only H.264 encoders.
  installCodecFixes();
  const tries: Tries = { baseline: false, writingSound: false };
  const encoder: PartEncoder = {
    async supports(plan) {
      if (options.avcOnly && plan.codec !== 'avc') return false;
      if (options.facts.encoder === 'vp9' && plan.codec === 'avc') return false;
      return canConvertVideo(plan, plan.codec, options.signal);
    },
    async encode(plan, report) {
      const part = await convertTry(file, options, plan, tries, report);
      if (!options.replacement) return part;
      const bytes = await replaceVoice(part.bytes, options.replacement, options.recording?.audioBitrate, false);
      return { ...part, bytes, sound: true };
    },
    signal: options.signal,
    onProgress: options.onProgress,
  };
  return options.recording ? encodeRecording(options.recording, encoder) : encodePart(options.facts, options.end - options.start, encoder, options.forText);
}
