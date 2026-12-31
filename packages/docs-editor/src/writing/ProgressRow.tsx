/** A request under way: what it is doing, or why nothing is seen of it, with a button that stops it. */
import { Button } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { LoaderCircle, WifiOff } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useCutOff } from '../offline/connection.ts';
import { progressSaid, SLOW_AFTER_MS } from './requests.ts';

export function ProgressRow({ words, onStop }: { words: string; onStop: () => void }): ReactNode {
  const offline = useCutOff();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="flex items-center gap-2" role="status" data-progress={offline ? 'offline' : slow ? 'slow' : 'running'}>
      {offline ? <WifiOff className="size-4 text-chrome-muted" /> : <LoaderCircle className="size-4 animate-spin" />}
      <span className="flex-1">{progressSaid(words, { offline, slow })}</span>
      <Button onClick={onStop}>{uiText('Stop')}</Button>
    </div>
  );
}
