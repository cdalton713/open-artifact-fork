/**
 * A link as a QR code, for a phone on this network to open without typing it. Drawn here from the address alone:
 * nothing is sent anywhere.
 */

import { useMemo } from 'react';
import { qrPath } from '../../../../lib/qr.ts';

/** The QR code of `text`, dark on white in either theme (cameras read it best so), `size` pixels square. */
export function QrCode({ text, label, size = 168 }: { text: string; label: string; size?: number }) {
  const code = useMemo(() => qrPath(text), [text]);
  if (!code) return null;
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${code.size} ${code.size}`} shapeRendering="crispEdges" className="rounded-md" data-share-qr-code={text}>
      <rect width={code.size} height={code.size} fill="#fff" />
      <path d={code.d} fill="#000" />
    </svg>
  );
}
