/** "for Ada", muted, after the agent's name: the first name is seen, all of it is read out and in the tooltip. */
import { uiFormat } from '@openartifactsai/ui/language';
import type { ReactNode } from 'react';

const SLOT = '\u0000';

export function ForWhom({ name }: { name: string }): ReactNode {
  const [first = name, ...rest] = name.split(' ');
  const [before, after] = uiFormat`for ${SLOT}`.split(SLOT);
  return (
    <span className="min-w-0 truncate text-chrome-muted" title={name} data-for-whom="">
      {before}
      <bdi>
        {first}
        {rest.length ? <span className="sr-only"> {rest.join(' ')}</span> : null}
      </bdi>
      {after}
    </span>
  );
}
