/** Use the same engine check for text layout, video seeks and the presentation queue. */
let webKit: boolean | null = null;
export function inWebKit(): boolean {
  if (webKit === null) {
    try {
      webKit = typeof CSS !== 'undefined' && CSS.supports('-webkit-nbsp-mode', 'space');
    } catch {
      webKit = false;
    }
  }
  return webKit;
}
