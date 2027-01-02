import { useEffect, useState } from 'react';
import { watchCardPart } from './part-report.ts';

/** For a live card: give its frame `ref`; `missing` while the frame says the part it was opened at is not there. */
export function useCardPart(url: string | null): { ref: (frame: HTMLIFrameElement | null) => void; missing: boolean } {
  const [frame, ref] = useState<HTMLIFrameElement | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    setMissing(false);
    if (!frame || !url) return;
    return watchCardPart(frame, url, (found) => setMissing(!found));
  }, [frame, url]);
  return { ref, missing };
}
