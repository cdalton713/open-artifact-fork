/**
 * Drops the repeats of the key held down now, for a command that leaves
 * something else selected: held on, the key would go on to act on that.
 */
export function dropRepeats(doc: EventTarget = document): void {
  const held = new AbortController();
  const listening = { capture: true, signal: held.signal };
  const onKey = (event: Event): void => {
    if (!(event as KeyboardEvent).repeat) return held.abort();
    event.preventDefault();
    event.stopPropagation();
  };
  doc.addEventListener('keydown', onKey, listening);
  doc.addEventListener('keyup', () => held.abort(), listening);
}
