/** The key of the comments list, Alt+C on Windows and Linux. */
import { isApplePlatform } from '@openartifactsai/editor-kit';
import { type ComposingLike, isComposingKey } from '@openartifactsai/ui/keys';

type Press = ComposingLike & Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

/** Alt+C alone. ⌥C types a letter on Apple platforms, so it is no shortcut there; a keyboard that types no Latin letters is read by where the key is. */
export function isListKey(event: Press, apple = isApplePlatform()): boolean {
  if (apple || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || isComposingKey(event)) return false;
  return /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() === 'c' : event.code === 'KeyC';
}
