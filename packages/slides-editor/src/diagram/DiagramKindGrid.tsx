/** The types a diagram can be drawn as, each a small picture of its steps. */

import type { ReactNode } from 'react';
import { DIAGRAM_KINDS, type DiagramKind, type NodePath } from '@openartifactsai/slides-core';
import { ChoiceGrid } from '../components/ChoiceGrid.tsx';
import { uiText } from '../i18n/locale.ts';
import { DIAGRAM_PICTURE, diagramPicture } from '../lib/diagram-pictures.ts';
import { changeDiagram, DIAGRAM_KIND_NAMES } from '../services/diagram.ts';

const picture = (kind: DiagramKind): ReactNode => {
  const { viewBox, cells, lines } = diagramPicture(kind);
  return (
    <svg aria-hidden {...DIAGRAM_PICTURE} viewBox={viewBox} fill="currentColor" className="shrink-0">
      {lines.map((d) => (
        <path key={d} d={d} fill="none" stroke="currentColor" strokeWidth={10} />
      ))}
      {cells.map(({ x, y, w, h, round, outline, strength }) =>
        outline ? (
          <path key={`${x} ${y}`} d={outline} transform={`translate(${x} ${y}) scale(${w / 100} ${h / 100})`} fillOpacity={strength} />
        ) : (
          <rect key={`${x} ${y}`} x={x} y={y} width={w} height={h} rx={round ? w / 2 : 8} fillOpacity={strength} />
        ),
      )}
    </svg>
  );
};

const OPTIONS = DIAGRAM_KINDS.map((kind) => ({ value: kind, label: DIAGRAM_KIND_NAMES[kind], picture: picture(kind) }));

interface DiagramKindGridProps {
  path: NodePath;
  /** Null while its steps cannot come and go: any type draws it anew. */
  kind: DiagramKind | null;
  disabled: boolean;
}

export function DiagramKindGrid({ path, kind, disabled }: DiagramKindGridProps): ReactNode {
  return <ChoiceGrid aria-label={uiText('Diagram type')} value={kind} options={OPTIONS} disabled={disabled} onChange={(next) => changeDiagram(path, { do: 'draw as', kind: next })} />;
}
