/** The key that opens an editor on a tablet or phone with a keyboard attached. */

/** What of the device decides whether it loses the key that opened the editor. */
export interface TypingDevice {
  apple: boolean;
  touchPoints: number;
  /** `ReadableStream.from` is there: the WebKit versions that lose the key have it. */
  streamsFrom: boolean;
}

/**
 * Whether `key` has to be put in by hand after it opened the editor: a keyboard attached to an iPad or iPhone sends
 * the key's text to what had focus before, so the first character would be missing.
 */
export function losesFirstKey(key: string, device: TypingDevice): boolean {
  return device.apple && device.touchPoints > 1 && device.streamsFrom && [...key].length === 1;
}
