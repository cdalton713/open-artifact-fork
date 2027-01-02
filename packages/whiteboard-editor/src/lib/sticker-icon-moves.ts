/**
 * How each icon sticker moves when it plays (on hover in the picker, once
 * it is stuck on the board, and when the shared timer ends): the move that
 * suits what the icon shows. Icons not listed hop.
 */

import type { LineStickerMove } from '@openartifactsai/whiteboard-core';

/** Icons (lucide names) by the move they make. */
export const ICON_STICKER_MOVES: Readonly<Partial<Record<LineStickerMove, readonly string[]>>> = {
  beat: ['heart', 'heart-handshake', 'hand-heart', 'thumbs-up', 'thumbs-down', 'target', 'goal', 'circle-dot', 'megaphone', 'mic', 'headphones', 'circle-play', 'circle-pause', 'brain', 'brain-circuit', 'apple', 'network'],
  sparkle: ['star', 'sparkles', 'wand-sparkles', 'gem', 'trophy', 'medal', 'crown', 'award', 'party-popper', 'badge-check', 'gift', 'rainbow', 'palette', 'cake'],
  flicker: ['lightbulb', 'zap', 'flame', 'cloud-lightning', 'wifi', 'battery', 'plug', 'siren', 'satellite', 'cpu', 'monitor', 'ghost'],
  spin: ['settings', 'refresh-cw', 'loader', 'sun', 'snowflake', 'compass', 'atom', 'globe', 'earth', 'dice-5', 'repeat', 'history', 'clock', 'timer', 'volleyball', 'pizza', 'cookie', 'dna', 'infinity', 'shapes'],
  swing: ['bell', 'key', 'key-round', 'tag', 'anchor', 'ticket', 'umbrella', 'paperclip', 'lock', 'lock-open', 'magnet', 'briefcase', 'luggage', 'id-card', 'bookmark', 'pin', 'map-pin', 'scale', 'hourglass'],
  rattle: ['alarm-clock', 'bell-ring', 'triangle-alert', 'circle-alert', 'clock-alert', 'hammer', 'drill', 'pickaxe', 'shovel', 'wrench', 'construction', 'piggy-bank', 'coins', 'gamepad-2', 'dumbbell', 'angry', 'popcorn', 'calculator'],
  shake: ['x', 'circle-x', 'ban', 'trash-2', 'frown', 'annoyed', 'meh', 'eye-off', 'circle-stop', 'traffic-cone', 'skull', 'arrow-left', 'arrow-right', 'move', 'scissors', 'ruler'],
  nod: ['check', 'circle-check', 'shield-check', 'user-check', 'file-check', 'clipboard-check', 'calendar-check', 'list-checks', 'smile', 'laugh', 'smile-plus', 'hand', 'hand-metal', 'handshake', 'vote', 'bot', 'baby', 'person-standing', 'user', 'users', 'user-plus', 'graduation-cap', 'circle-help'],
  flutter: ['flag', 'bird', 'feather', 'leaf', 'wind', 'plane', 'newspaper', 'book-open', 'sailboat', 'banknote', 'receipt', 'sticky-note', 'mail', 'map', 'file-text', 'notebook-pen', 'tent', 'waves', 'sticker', 'swatch-book'],
  sway: ['flower', 'sprout', 'trees', 'tree-pine', 'music', 'guitar', 'ship', 'cloud', 'cloud-rain', 'droplet', 'moon', 'sunrise', 'ice-cream-cone', 'cup-soda', 'coffee', 'flask-conical', 'thermometer', 'pencil', 'paintbrush', 'pen-tool', 'carrot'],
  scuttle: ['bug', 'cat', 'dog', 'rabbit', 'squirrel', 'snail', 'fish', 'shell', 'paw-print', 'footprints', 'car', 'bike', 'train', 'bus', 'truck', 'shopping-cart', 'route'],
  turn: ['eye', 'search', 'telescope', 'glasses', 'camera', 'door-open', 'signpost', 'milestone', 'shuffle', 'undo-2', 'split', 'merge', 'navigation', 'git-branch', 'git-merge', 'git-fork', 'workflow'],
  bob: ['rocket', 'arrow-up', 'arrow-down', 'trending-up', 'trending-down', 'chart-bar', 'chart-line', 'chart-pie', 'mountain', 'mountain-snow', 'layers', 'package', 'box', 'blocks', 'toy-brick', 'inbox', 'archive', 'database', 'server', 'funnel'],
};

const MOVE_BY_ICON: ReadonlyMap<string, LineStickerMove> = new Map(
  Object.entries(ICON_STICKER_MOVES).flatMap(([move, icons]) => icons.map((icon) => [icon, move as LineStickerMove] as const)),
);

/** The move an icon sticker makes. */
export function iconStickerMove(icon: string): LineStickerMove {
  return MOVE_BY_ICON.get(icon) ?? 'hop';
}
