/** A text as a QR code, worked out here from the text alone: nothing is sent anywhere. Pure, so it runs under `node --test`. */

import { encode } from 'uqr';

/** The modules of `text`'s QR code as one SVG path, one unit a module, with a quiet border; `null` when it does not fit. */
export function qrPath(text: string): { size: number; d: string } | null {
  let code;
  try {
    code = encode(text, { ecc: 'M', border: 2 });
  } catch {
    return null;
  }
  let d = '';
  code.data.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) d += `M${x} ${y}h1v1h-1z`;
  }));
  return { size: code.size, d };
}
