import { SAMPLE_VOICES } from '@openartifactsai/motion-core';

export type SampleClips = ReadonlyMap<string, string>;

const previews = {
  buttery: new URL('./voice-preview-buttery.mp3', import.meta.url),
  airy: new URL('./voice-preview-airy.mp3', import.meta.url),
  glassy: new URL('./voice-preview-glassy.mp3', import.meta.url),
  rounded: new URL('./voice-preview-rounded.mp3', import.meta.url),
};

/** Load the four synthesized clips on demand. A failed request leaves the picker ready to retry. */
export async function voiceSamples(read: (file: URL) => Promise<Response> = fetch): Promise<SampleClips | null> {
  try {
    const clips = await Promise.all(SAMPLE_VOICES.map(async (id) => {
      const reply = await read(previews[id]);
      if (!reply.ok) return null;
      const bytes = new Uint8Array(await reply.arrayBuffer());
      if (bytes.length < 4 || (String.fromCharCode(...bytes.subarray(0, 3)) !== 'ID3' && !(bytes[0] === 255 && bytes[1]! >= 224))) return null;
      let data = '';
      for (const byte of bytes) data += String.fromCharCode(byte);
      return [id, 'data:audio/mpeg;base64,' + btoa(data)] as const;
    }));
    const ready = new Map(clips.filter((entry) => entry !== null));
    return ready.size === SAMPLE_VOICES.length ? ready : null;
  } catch {
    return null;
  }
}
