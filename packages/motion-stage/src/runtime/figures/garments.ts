import { clamp, num, record, str, type Values } from './space.ts';

export function drapes(piece: Values): boolean {
  switch (piece.is) {
    case 'hood': return true;
    case 'wrap': return Boolean(piece.down || (piece.knot && num(piece.tail) > 14));
    default: return false;
  }
}

/** Clothes worn on the torso get the same cut whether the kind is given or inferred. */
export function garment(piece: Values, young: boolean): Values {
  if (piece.is === 'hood') return { ...piece, up: piece.up !== false && piece.up !== 0 };
  if (piece.is && piece.is !== 'garment') return piece;
  const { is: _kind, ...clothing } = piece;
  const legs = Boolean(piece.legs);
  const from = num(piece.from, legs ? 3.5 : 0);
  const upper = from < 0.5;
  const hem = num(piece.to, legs ? 9 : upper ? 4.5 : 7.2);
  const ease = clamp(num(piece.ease, 3), 0, 40) * (legs ? 0.85 : 0.65);
  return {
    ...clothing,
    from,
    to: young && (legs || !upper) ? Math.max(hem, 6.4) : hem,
    fit: piece.fit ?? (piece.cape ? 0 : legs ? 0.35 : 0.65),
    ...(piece.cape ? { flare: piece.flare ?? 0.22, open: piece.open ?? [10, 46] } : {}),
    ease: young ? Math.max(ease, 1.4) : ease,
    color: str(clothing.color, '#8b9099'),
    sleeve: num(record(piece.sleeve).to, num(piece.sleeve, legs ? 0.96 : 0.3)),
  };
}

function rgb(text: string): [number, number, number] | null {
  if (!/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(text)) return null;
  const hex = text.length === 4 ? text.slice(1).replace(/./g, '$&$&') : text.slice(1);
  const bits = Number.parseInt(hex, 16);
  return [bits >> 16, (bits >> 8) & 255, bits & 255];
}
const hex = (...channels: number[]): string => '#' + channels.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

function coversBody(piece: Values, young: boolean): boolean {
  switch (piece.is) {
    case 'socks': return num(piece.to, 9) <= 8.3;
    case 'shoes':
    case 'boots': return num(piece.to, 9) <= 7;
    case 'tie':
    case 'scarf': return young;
    default: return piece.is && piece.is !== 'garment' ? young && drapes(piece) : num(piece.from) <= 5.5;
  }
}

/** Keep a garment distinguishable from skin, including the end of a child's hood or scarf. */
export function fabricColor(piece: Values, skin: string, young: boolean): string {
  const tint = str(piece.color);
  const fabric = rgb(tint);
  const wearer = rgb(skin);
  if (!fabric || !wearer || !coversBody(piece, young)) return tint;
  const [red, green, blue] = fabric;
  const peak = Math.max(...fabric);
  if (!peak) return tint;
  const vivid = 1 - Math.min(...fabric) / peak;
  const phase = Math.atan2(1.732 * (green - blue), 2 * red - green - blue) * 180 / Math.PI;
  const distance = Math.hypot(red - wearer[0], green - wearer[1], blue - wearer[2]) / 255;
  const pale = 0.3 * red + 0.59 * green + 0.11 * blue > 0.62 * 255;
  if (young && pale && red === peak && distance < 0.36 && vivid < 0.4) {
    return vivid > 0.1 && phase < 12 ? '#c8608f' : hex(peak * 0.72, peak * 0.82, peak * 0.93);
  }
  const warm = phase >= 8 && phase <= (vivid > 0.55 ? 36 : 41);
  if (!warm || vivid < 0.12 || vivid > 0.88 || peak < 0.16 * 255) return tint;
  const tailored = piece.lapel || piece.open || piece.cape || piece.quilt || num(piece.flare) > 0.3 || num(piece.ease) > 3.2;
  if (!young && (distance >= 0.3 || (!piece.legs && !piece.is && tailored))) return tint;
  return phase >= 19
    ? hex(peak * 0.8, peak * 0.82, peak * (0.8 - 0.6 * vivid))
    : hex(peak * 0.92, peak * 0.7 * (1 - vivid), peak * 0.82 * (1 - 0.8 * vivid));
}
