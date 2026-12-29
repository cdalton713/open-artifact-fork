export interface Fabric {
  kind?: 'garment' | 'hood' | 'wrap' | 'tie' | 'scarf' | 'socks' | 'shoes' | 'boots' | 'hat' | 'belt';
  color: string;
  down?: boolean;
  knot?: boolean;
  tail?: number;
  from?: number;
  to?: number;
  trousers?: boolean;
  tailored?: boolean;
  edged?: boolean;
}

export interface FabricPaint {
  fill: string;
  trim?: string;
  cloth?: string;
}

export function hangingCloth(item: Omit<Fabric, 'color'>): boolean {
  switch (item.kind) {
    case 'hood': return true;
    case 'wrap': return item.down === true || (item.knot === true && Number(item.tail) > 14);
    default: return false;
  }
}

function needsContrast(item: Fabric, mode: number): boolean {
  switch (item.kind) {
    case undefined:
    case 'garment': return (item.from ?? 0) <= 5.5;
    case 'socks': return (item.to ?? 9) <= 8.3;
    case 'boots':
    case 'shoes': return (item.to ?? 9) <= 7;
    case 'tie':
    case 'scarf': return mode > 0;
    default: return mode > 0 && hangingCloth(item);
  }
}

type Rgb = readonly [number, number, number];
function rgb(value: string): Rgb | undefined {
  if (!value.startsWith('#') || ![4, 7].includes(value.length) || /[^0-9a-f]/i.test(value.slice(1))) return undefined;
  const digits = value.length === 7 ? value.slice(1) : [...value.slice(1)].map(char => char.repeat(2)).join('');
  const n = parseInt(digits, 16);
  return [n >>> 16, (n >>> 8) & 255, n & 255];
}

function hex(...values: number[]): string {
  return '#' + values.map(n => Math.min(255, Math.max(0, Math.round(n))).toString(16).padStart(2, '0')).join('');
}

/** Choose a distinct dye for warm fabrics close to the complexion. */
export function fabricPaint(item: Fabric, skin: string, mode: 0 | 1 | 2): FabricPaint {
  const original = item.color;
  const plain = item.kind === undefined || item.kind === 'garment';
  const paint = (fill = original): FabricPaint =>
    (item.kind === 'hood' || item.kind === 'wrap') && !hangingCloth(item) ? { fill } : { fill, cloth: fill };
  const dye = rgb(original), face = rgb(skin);
  if (!dye || !face || !needsContrast(item, mode)) return paint();
  const [red, green, blue] = dye;
  const peak = Math.max(...dye), low = Math.min(...dye);
  const colorfulness = peak ? (peak - low) / peak : 0;
  const angle = Math.atan2((green - blue) * 1.732, 2 * red - green - blue) * 180 / Math.PI;
  const hue = angle < 0 ? angle + 360 : angle;
  const lightness = (30 * red + 59 * green + 11 * blue) / 25500;
  const distance = Math.hypot(red - face[0], green - face[1], blue - face[2]) / 255;
  const lightRed = peak === red && colorfulness < 0.4 && lightness > 0.62;
  if (mode === 1 && distance < 0.36 && lightRed) {
    const rosy = colorfulness > 0.1 && (hue > 300 || hue < 12);
    return paint(rosy ? '#c8608f' : hex(peak * 0.72, peak * 0.82, peak * 0.93));
  }
  const warm = hue >= 8 && hue <= (colorfulness > 0.55 ? 36 : 41);
  if (!warm || peak < 0.16 * 255 || colorfulness < 0.12 || colorfulness > 0.88) return paint();
  if (!mode && plain && item.tailored && !item.trousers) return paint();
  if (mode || distance < 0.3) {
    const tint = (reach: number) => peak - reach * (peak - low);
    return paint(hue >= 19 ? hex(0.8 * peak, 0.82 * peak, 0.8 * tint(0.75)) : hex(0.92 * peak, 0.7 * low, 0.82 * tint(0.8)));
  }
  if (!plain || item.edged) return paint();
  const trim: Rgb = lightness > 0.3 ? [0.1, 0.08, 0.1] : [0.85, 0.85, 0.8];
  const fill = lightness > 0.55 ? hex(0.95 * peak, 0.78 * peak + 0.17 * low, 0.15 * peak + 0.8 * low) : original;
  return { ...paint(fill), trim: hex(...dye.map((n, i) => n * 0.55 + 255 * trim[i] * 0.45)) };
}
