/** The colors and the text size a chart has where it stands on its slide. */

import { chartLook, nodeAt, type ChartLook, type NodePath, type Slide } from '@openartifactsai/slides-core';

export const chartLookAt = (slide: Slide, path: NodePath): ChartLook =>
  chartLook([slide.style, ...path.map((_, depth) => nodeAt(slide, path.slice(0, depth + 1))?.style ?? {})]);
