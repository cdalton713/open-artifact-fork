/**
 * The Slides artifact model, shared by the editor, the type server and the
 * command line: the slide HTML subset (compiler and serializer), the deck
 * index and its merges, outline sections, element addressing, immutable
 * edits, element locks, view context and whole-project checks.
 */

export * from './limits.ts';
export * from './deck-pictures.ts';
export * from './inline-pictures.ts';
export * from './slide-size.ts';
export * from './model.ts';
export * from './connectors.ts';
export * from './off-slide.ts';
export * from './icons.ts';
export * from './text.ts';
export * from './search.ts';
export * from './language.ts';
export * from './video.ts';
export * from './timing.ts';
export * from './note-lists.ts';
export * from './note-edits.ts';
export * from './notes.ts';
export * from './unicode-math.ts';
export * from './kept-markup.ts';
export * from './media-options.ts';
export * from './line-looks.ts';
export * from './list-markers.ts';
export * from './cell-pictures.ts';
export * from './table-spans.ts';
export * from './table-lines.ts';
export * from './shape-geometry.ts';
export * from './charts/amounts.ts';
export * from './charts/model.ts';
export * from './charts/cells.ts';
export * from './charts/markup.ts';
export * from './charts/draw.ts';
export * from './charts/look.ts';
export { sampleChart, type SampleNames } from './charts/sample.ts';
export {
  asksShare as asksChartShare,
  bubbleSizes as chartBubbleSizes,
  axisFormat as axisNumberFormat,
  drawnSeries as drawnChartSeries,
  drawsLine as chartDrawsLine,
  drawsMarkers as chartDrawsMarkers,
  drawsTrend as chartDrawsTrend,
  errorOf as chartValueError,
  hasTable as chartHasTable,
  hasTotals as chartHasTotals,
  isDense as chartIsDense,
  isListed as chartListsSeries,
  isFunnel as chartIsFunnel,
  isRadar as chartIsRadar,
  isRound as chartIsRound,
  isStacked as chartSeriesIsStacked,
  isWaterfall as chartIsWaterfall,
  labelFormat as chartLabelFormat,
  labelPlace as chartLabelPlace,
  labelWords as chartLabelWords,
  legendPlace as chartLegendPlace,
  onRight as chartSeriesOnRight,
  pointColor as chartValueColor,
  rowName as chartRowName,
  seriesKind as chartSeriesKind,
  totalWords as chartTotalWords,
  touchesEdges as chartTouchesEdges,
  valueFormat as chartValueFormat,
  valueSpans as chartValueSpans,
} from './charts/shown.ts';
export { barOverlap as chartBarOverlap } from './charts/bars.ts';
export { rowDays as chartRowDays, spansMonths } from './charts/dates.ts';
export { lineWidth as chartLineWidth, markerSize as chartMarkerSize } from './charts/strokes.ts';
export { switchChartKind, withColorsFilled, withLabelsUnmoved, withSeriesKind, withSeriesOnAxis } from './charts/switch.ts';
export { chartInWords } from './charts/spoken.ts';
export { estimateTextWidth, type TextWidth } from './charts/labels.ts';
export * from './diagram/diagram.ts';
export * from './diagram/kinds.ts';
export * from './diagram/part-mark.ts';
export { STEP_MOVES, type StepMove } from './diagram/plan.ts';
export { layOut as layOutDiagram, type StepTree } from './diagram/layout.ts';
export type { DrawnSizes } from './diagram/outline.ts';
export * from './diagram/fit-words.ts';
export { settleMoved } from './diagram/follow.ts';
export * from './css/color.ts';
export * from './css/values.ts';
export { parseHtml, type HtmlElement, type HtmlNode } from '@openartifactsai/dc/html';
export * from './css/clip-path.ts';
export * from './css/properties.ts';
export * from './compile.ts';
export * from './serialize.ts';
export * from './ids.ts';
export { elementPrint, findCommented, isElementPrint, type ElementPrint, type FoundElement } from './comment-prints.ts';
export * from './edit.ts';
export * from './budget.ts';
export * from './was-table.ts';
export * from './weight-marks.ts';
export * from './flow-group.ts';
export * from './flow-shift.ts';
export * from './group-frame.ts';
export * from './drawing-split.ts';
export * from './highlight.ts';
export * from './svg-ink.ts';
export * from './table-format.ts';
export * from './text-fit.ts';
export * from './locks.ts';
export * from './faces.ts';
export * from './font-range.ts';
export * from './office-fonts.ts';
export * from './deck.ts';
export * from './cards.ts';
export * from './merge-html.ts';
export * from './replace.ts';
export * from './sections.ts';
export * from './templates.ts';
export * from './starter.ts';
export * from './view-context.ts';
export * from './check.ts';
export * from './css/selectors.ts';
export * from './css/sheet.ts';
export * from './source.ts';
export * from './deck-reading.ts';
export * from './design-colors.ts';
