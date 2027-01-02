import { useId, useLayoutEffect } from 'react';
import type { NormalizedFont } from '@openartifactsai/design-system-core';
import { useFileSource, useMediaUrl } from '../files/file-source.ts';
import { useFiles } from '../sync/files.ts';

interface FontSampleProps {
  path?: string;
  blob?: string;
  font?: NormalizedFont;
  className?: string;
}

/** Two files can have the same family, style and weight. Give each sample a face of its own. */
export function FontSample({ path, blob, font, className }: FontSampleProps) {
  const family = 'specimen-' + useId();
  const source = useFileSource(path, blob);
  const revision = useFiles((s) => path ? s.listing[path]?.hash : undefined);
  const url = useMediaUrl(source, revision);
  const { weight, style, features } = font ?? {};
  useLayoutEffect(() => {
    if (!url) return;
    const face = new FontFace(family, `url("${url}")`, { weight, style, featureSettings: features, display: 'swap' });
    document.fonts.add(face);
    return () => { document.fonts.delete(face); };
  }, [family, url, weight, style, features]);
  return (
    <span data-font-sample="" className={className} style={{
      fontFamily: `"${family}", system-ui, sans-serif`,
      fontWeight: weight ? Number(weight.split(' ')[0]) : undefined,
      fontStyle: style,
    }}>{font?.family ?? 'Ag'}</span>
  );
}
