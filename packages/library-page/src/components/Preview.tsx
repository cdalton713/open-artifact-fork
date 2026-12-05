/**
 * An artifact's picture: its saved thumbnail when it has one that loads, else a drawing of its type with its title.
 * The library's cards and the Collections tab use it.
 */
import { useState } from 'react';
import { usePageEnv } from '../env.tsx';
import type { PageArtifact } from '../library/routes.ts';
import { Drawn } from '../look.tsx';

export function Preview({ artifact }: { artifact: Pick<PageArtifact, 'id' | 'type' | 'title' | 'thumbnail'> }) {
  const { api } = usePageEnv();
  const url = artifact.thumbnail === null ? null : api.thumbnailUrl(artifact.id, artifact.thumbnail);
  const [broken, setBroken] = useState<string | null>(null);
  const shown = url !== null && broken !== url;
  return (
    <span className="oa-preview" data-stack={shown && artifact.type === 'docs'}>
      {shown ? (
        <span className="oa-sheet">
          <img src={url} alt="" draggable={false} onError={() => setBroken(url)} />
        </span>
      ) : (
        <Drawn type={artifact.type} title={artifact.title} />
      )}
    </span>
  );
}
