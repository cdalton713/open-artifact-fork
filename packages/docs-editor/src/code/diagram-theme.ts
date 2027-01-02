/**
 * How diagrams look on the page: quiet boxes with thin lines in the page's own ink, one accent for decisions, amber
 * notes, and the page's text size. The renderer measures words with these sizes, so the sheet and the layout agree.
 */

export type DiagramMode = 'light' | 'dark';

/** The text a diagram is set in, read from the page. */
export interface DiagramType {
  body: number;
  bodyLead: number;
  small: number;
  smallLead: number;
  weight: number;
  family: string;
}

/** Sizes for diagram text from the page's own: labels on lines and titles are a step smaller, never under 11px. */
export function diagramType(page: { size: number; lead: number | null; weight: number; family: string }): DiagramType {
  const body = page.size;
  const small = Math.max(11, Math.round(body * 0.875));
  const lead = page.lead !== null && page.lead >= body && page.lead <= body * 3 ? page.lead : Math.round(body * 15) / 10;
  return { body, bodyLead: lead, small, smallLead: Math.round(small * 1.4), weight: page.weight, family: page.family };
}

interface Colours {
  page: string;
  box: string;
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  hairline: string;
  strong: string;
  stronger: string;
  tint: string;
  accent: string;
  warning: string;
  danger: string;
  /** Grounds and borders in those three, as faint as the page's own. */
  washes: Readonly<Record<Wash, string>>;
  series: readonly string[];
}

type Wash = 'accentWash' | 'accentEdge' | 'warningWash' | 'warningEdge' | 'dangerWash' | 'dangerEdge';
type Inks = 'ink' | 'inkSecondary' | 'inkMuted' | 'hairline' | 'strong' | 'stronger' | 'tint';

/** The solid colours of each mode, how much of its ink the others are, and how much of a colour each wash is. */
const PALETTE: Record<DiagramMode, { solid: Omit<Colours, Inks | 'washes'>; over: string; inks: Record<Inks, number>; washes: Record<Wash, number> }> = {
  light: {
    solid: { page: '#ffffff', box: '#ffffff', accent: '#257de0', warning: '#fbb315', danger: '#c83839', series: ['#2a78d6', '#eb6834', '#1baf7a', '#0d366b', '#d55181', '#008300', '#4a3aa7', '#e66767'] },
    over: '#000000',
    inks: { ink: 90, inkSecondary: 60, inkMuted: 46.7, hairline: 8, strong: 20, stronger: 40, tint: 5 },
    washes: { accentWash: 12, accentEdge: 22.2, warningWash: 12, warningEdge: 28.9, dangerWash: 12, dangerEdge: 22.2 },
  },
  dark: {
    solid: { page: '#161616', box: '#1f1f1f', accent: '#257de0', warning: '#fbb315', danger: '#dc3c3d', series: ['#3987e5', '#d95926', '#199e70', '#9ec5f4', '#d55181', '#008300', '#9085e9', '#e66767'] },
    over: '#ffffff',
    inks: { ink: 93, inkSecondary: 57, inkMuted: 40, hairline: 4, strong: 20, stronger: 40, tint: 5 },
    washes: { accentWash: 12, accentEdge: 22.2, warningWash: 8, warningEdge: 15.2, dangerWash: 20, dangerEdge: 22.2 },
  },
};

/** The red its washes are made of, a little brighter than the light mode's own. */
const DANGER_WASH = '#dc3c3d';

const channels = (hex: string): number[] => [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16));

/** `percent` of one colour over another. */
export function mixed(over: string, percent: number, under: string): string {
  const [a, b] = [channels(over), channels(under)];
  return `#${a.map((value, at) => Math.round((value * percent + b[at]! * (100 - percent)) / 100).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The mode's colours. The sheet's inks are see-through, as the page's are, so a line over a tinted group darkens with
 * it; the renderer works out other colours from its own and gets them solid.
 */
function coloursOf(mode: DiagramMode, solid: boolean): Colours {
  const { solid: fixed, over, inks, washes } = PALETTE[mode];
  const ink = (percent: number, under = fixed.page) => (solid ? mixed(over, percent, under) : `rgba(${channels(over).join(',')},${percent / 100})`);
  const wash = (name: Wash) => mixed(name.startsWith('accent') ? fixed.accent : name.startsWith('warning') ? fixed.warning : DANGER_WASH, washes[name], fixed.page);
  const washed = { accentWash: wash('accentWash'), accentEdge: wash('accentEdge'), warningWash: wash('warningWash'), warningEdge: wash('warningEdge'), dangerWash: wash('dangerWash'), dangerEdge: wash('dangerEdge') };
  return { ...fixed, washes: washed, ink: ink(inks.ink), inkSecondary: ink(inks.inkSecondary), inkMuted: ink(inks.inkMuted), hairline: ink(inks.hairline), strong: ink(inks.strong, fixed.box), stronger: ink(inks.stronger), tint: ink(inks.tint) };
}

const RADIUS = 8;
const LINE = 1.25;
/** Marks on lines other than arrowheads are drawn at this share of the renderer's size (diagram-finish.ts), with lines as thick as the rest. */
export const MARK_SCALE = 0.7;
/** Words on the mode's colours, and on a ground the source gives that the mode's own ink cannot be read on. */
const ON_COLOUR: Readonly<Record<DiagramMode, string>> = { light: '#ffffff', dark: '#0b0b0b' };
/** The renderer numbers its sections over twelve classes; the page has eight colours for them. */
const SECTIONS = 12;

const rule = (selectors: readonly string[] | string, style: Readonly<Record<string, string | number>>): string =>
  `${typeof selectors === 'string' ? selectors : selectors.join(',')}{${Object.entries(style)
    .map(([name, value]) => `${name}:${value}`)
    .join(';')}}`;

function sectionRules(colours: Colours): string[] {
  return colours.series.flatMap((colour, at) => {
    const classes: number[] = [];
    for (let section = at; section < SECTIONS; section += colours.series.length) classes.push(section - 1);
    const heading = classes.map(section => `.timeline-node.section-${section} path`);
    const event = classes.map(section => `.eventWrapper>.timeline-node.section-${section} path`);
    return [
      rule([...heading, `rect.section-type-${at}`], { fill: mixed(colour, 36, colours.box) }),
      rule([...event, `rect.task-type-${at}`], { fill: mixed(colour, 26, colours.box) }),
      rule(classes.map(section => `.timeline-node.section-${section} line`), { stroke: colour }),
      ...(at < 6 ? [rule(`circle.actor-${at}`, { fill: colour, stroke: colours.page })] : []),
    ];
  });
}

/** The sheet put into every diagram. */
export function diagramSheet(mode: DiagramMode, type: DiagramType): string {
  const c = coloursOf(mode, false);
  const box = { fill: c.box, stroke: c.stronger, 'stroke-width': '1px' };
  const round = { rx: RADIUS, ry: RADIUS };
  const line = { stroke: c.inkMuted, 'stroke-width': `${LINE}px` };
  const body = { 'font-size': `${type.body}px`, 'line-height': `${type.bodyLead}px`, 'font-weight': type.weight };
  const small = { 'font-size': `${type.small}px`, 'line-height': `${type.smallLead}px` };
  const words = { color: c.ink, fill: c.ink };
  const state = '&[aria-roledescription=stateDiagram]';
  const er = '&[aria-roledescription=er]';
  const own = `.diagram-on-${mode === 'dark' ? 'pale' : 'deep'}`;
  return [
    rule('&,text,.label,.nodeLabel,.edgeLabel,.cluster-label,.messageText,.noteText,.labelText,.loopText,.actor,foreignObject div', { 'font-family': type.family }),
    // Boxes
    rule(['rect', 'polygon', 'circle', 'ellipse', 'path'].map(shape => `.node ${shape}`), box),
    rule('.node rect,.node .basic', round),
    rule('.node.diagram-decision polygon', { fill: mixed(c.accent, 20, c.box), stroke: mixed(c.accent, 55, c.box) }),
    rule('.node.diagram-terminal :is(rect,path,circle,ellipse)', { fill: c.box, stroke: c.inkMuted }),
    rule('.node .label,.nodeLabel,.nodeLabel p', { color: c.ink, ...body }),
    rule('.label text,.label tspan', { fill: c.ink }),
    // Lines and their marks
    rule('.flowchart-link,.edgePath .path,.transition,.relation,path.er,.relationshipLine', { ...line, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }),
    rule('.edge-thickness-normal', { 'stroke-width': `${LINE}px` }),
    rule('.edge-thickness-thick', { 'stroke-width': `${LINE * 2}px` }),
    rule('.marker,.arrowheadPath,.arrowMarkerPath', { fill: c.inkMuted, stroke: c.inkMuted }),
    rule('.marker.cross', { stroke: c.inkMuted }),
    rule('.diagram-arrow path,[id*="-barbEnd"] path', { fill: c.inkMuted, stroke: 'none' }),
    rule(['path', 'circle', 'polygon', 'line'].map(shape => `.diagram-mark ${shape}`), { 'stroke-width': `${Math.round((LINE / MARK_SCALE) * 100) / 100}px` }),
    rule(`${er} .diagram-mark circle`, { fill: c.page }),
    // Words on lines
    rule('.edgeLabel,.edgeLabel p,.labelBkg', { 'background-color': 'transparent' }),
    rule('.edgeLabel rect', { opacity: 0 }),
    rule('.edgeLabel p:not(:empty)', { display: 'inline-block', 'background-color': c.page, 'border-radius': `${RADIUS}px`, padding: '2px 6px', color: c.inkSecondary, ...small, 'font-weight': type.weight }),
    rule('.edgeLabel .label span,.edgeLabel span.edgeLabel', { color: c.inkSecondary }),
    // Groups
    rule('.cluster rect,.statediagram-cluster rect.outer', { fill: c.tint, stroke: c.hairline, 'stroke-width': '1px', ...round }),
    rule('.statediagram-cluster .inner', { fill: c.page, stroke: c.hairline }),
    rule('.cluster-label .nodeLabel,.cluster-label p,.cluster-label span,.cluster text,.cluster span', { color: c.inkSecondary, fill: c.inkSecondary, ...small, 'font-weight': 600 }),
    // States
    rule('.node circle.state-start,.node .fork-join', { fill: c.inkSecondary, stroke: c.inkSecondary }),
    rule('.node circle.state-end', { fill: c.box, stroke: c.inkSecondary, 'stroke-width': '1.5px' }),
    rule('.end-state-inner,.node .end-state-inner', { fill: c.inkSecondary, stroke: 'none' }),
    rule(`${state} .node>.outer-path>path`, { fill: c.box, stroke: c.inkSecondary, 'stroke-width': '1.5px' }),
    rule(`${state} .node>.outer-path>g>path`, { fill: c.inkSecondary, stroke: 'none' }),
    rule('.statediagram-state .divider,.divider', { stroke: c.hairline }),
    // Notes
    rule('.statediagram-note rect,.note', { fill: mixed(c.warning, 26, c.box), stroke: mixed(c.warning, 75, c.box), 'stroke-width': '1px', ...round }),
    rule('.statediagram-note .nodeLabel,.statediagram-note p,.noteText,.noteText>tspan', { ...words, ...small, 'font-weight': type.weight }),
    // Classes and entities
    rule('g.classGroup rect,g.classGroup line,.node .divider path', { stroke: c.stronger }),
    rule('.node .label-group .nodeLabel,.node .annotation-group .nodeLabel', { 'font-weight': 600 }),
    rule(['members-group', 'methods-group', 'attribute-type', 'attribute-name', 'attribute-keys', 'attribute-comment'].map(part => `.node .${part} .nodeLabel`), { 'font-weight': type.weight, ...small }),
    rule(`${er} .row-rect-odd>path:first-child`, { fill: c.box }),
    rule(`${er} .row-rect-even>path:first-child`, { fill: c.tint }),
    rule([`${er} .row-rect-odd>path+path`, `${er} .row-rect-even>path+path`, `${er} .divider path`], { stroke: c.hairline }),
    rule('.relationshipLabelBox', { fill: c.page, opacity: 1 }),
    rule('.relationshipLabel', { fill: c.inkSecondary }),
    // Sequences
    rule('.actor', box),
    rule('rect.actor', round),
    rule('text.actor,text.actor>tspan,.messageText,.messageText>tspan', { fill: c.ink, stroke: 'none' }),
    rule('.actor-line', { stroke: c.stronger, 'stroke-width': `${LINE}px`, 'stroke-dasharray': 'none' }),
    rule('.messageLine0,.messageLine1', { ...line, 'stroke-linecap': 'round' }),
    rule('.messageLine1', { 'stroke-dasharray': '5 4' }),
    rule('[id$="-arrowhead"]:not(.diagram-arrow) path,[id$="-filled-head"] path', { fill: c.inkMuted, stroke: c.inkMuted }),
    rule('[id$="-crosshead"] path', { fill: 'none', stroke: c.inkMuted }),
    rule('[id$="-sequencenumber"]', { fill: c.accent }),
    rule('.sequenceNumber', { fill: '#ffffff' }),
    rule('.labelBox', { fill: c.tint, stroke: c.hairline }),
    rule('.labelText,.labelText>tspan', { fill: c.inkSecondary, stroke: 'none', 'font-weight': 600 }),
    rule('.loopText,.loopText>tspan,.sectionTitle,.sectionTitle>tspan', { fill: c.inkSecondary, stroke: 'none' }),
    rule('.loopLine', { stroke: c.stronger, fill: 'none', 'stroke-width': `${LINE}px` }),
    rule('.activation0,.activation1,.activation2', { fill: mixed(c.accent, 20, c.box), stroke: mixed(c.accent, 55, c.box) }),
    rule('g rect.rect', { stroke: c.hairline, fill: c.tint }),
    rule('.diagram-person-tile', box),
    rule('.diagram-person-glyph', { fill: 'none', stroke: c.inkSecondary, 'stroke-width': '1.75px', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    // Icons and pictures
    rule(['path', 'circle', 'ellipse', 'rect'].map(shape => `.icon-shape .icon ${shape}`), { fill: 'none', stroke: c.inkSecondary }),
    rule('.icon-shape,.image-shape,.icon-shape p,.image-shape p', { 'background-color': 'transparent' }),
    // Gantt, timeline, journey
    rule('.grid .tick line', { stroke: c.hairline }),
    rule('.grid .tick text,.taskTextOutsideRight,.taskTextOutsideLeft,.sectionTitle', { fill: c.inkSecondary }),
    rule('.today', { stroke: c.danger }),
    rule('circle[class^=actor-]', { fill: c.inkMuted, stroke: c.page }),
    ...sectionRules(c),
    rule('.timeline-node text,.timeline-node tspan', { fill: c.ink }),
    rule('.timeline-node text', { 'font-weight': 600 }),
    rule('.eventWrapper>.timeline-node text', { 'font-weight': type.weight }),
    rule('.eventWrapper', { filter: 'none' }),
    rule('.lineWrapper>line', { stroke: c.inkMuted, 'stroke-width': '2px' }),
    rule('.lineWrapper>line[stroke-dasharray]', { 'stroke-width': `${LINE}px` }),
    rule('rect.journey-section,rect.task[class*=task-type-]', { stroke: 'none', ...round }),
    rule('div.journey-section>.label,div.task>.label', { color: c.ink, ...small }),
    rule('div.journey-section>.label', { 'font-weight': 600 }),
    rule('text.legend,text.legend>tspan', { fill: c.ink }),
    rule('&>line[marker-end]:not([class])', { stroke: c.inkMuted, 'stroke-width': '2px' }),
    rule('line.task-line', { stroke: c.inkMuted }),
    rule('circle.face', { fill: c.box, stroke: c.inkSecondary }),
    rule('circle.face+g>circle,path.mouth', { fill: c.inkSecondary, stroke: c.inkSecondary }),
    rule('line.mouth', { stroke: c.inkSecondary }),
    // Words on a ground the source colours; there, a colour it gives the words too stays
    rule([`${own} .label`, `${own} .nodeLabel`, `${own} text`], { color: ON_COLOUR[mode], fill: ON_COLOUR[mode] }),
    rule([`${own} .nodeLabel :is(p,span)`, `${own} tspan`], { color: 'inherit', fill: 'inherit' }),
  ].join('');
}

/** Colours the renderer works out others from, or writes into the drawing itself. */
export function diagramVariables(mode: DiagramMode, type: DiagramType): Record<string, unknown> {
  const c = coloursOf(mode, true);
  const onSeries = ON_COLOUR[mode];
  const series = (at: number) => c.series[at % c.series.length]!;
  const numbered: Record<string, string> = {};
  for (let at = 0; at < 12; at++) {
    numbered[`cScale${at}`] = numbered[`cScaleInv${at}`] = numbered[`cScalePeer${at}`] = numbered[`pie${at + 1}`] = series(at);
    numbered[`cScaleLabel${at}`] = onSeries;
  }
  for (let at = 0; at < 8; at++) {
    numbered[`git${at}`] = numbered[`fillType${at}`] = series(at);
    numbered[`gitBranchLabel${at}`] = onSeries;
  }
  for (let at = 0; at < 6; at++) numbered[`actor${at}`] = series(at);
  const axis = (name: 'x' | 'y') => ({ [`${name}AxisTitleColor`]: c.inkSecondary, [`${name}AxisLabelColor`]: c.inkSecondary, [`${name}AxisTickColor`]: c.inkMuted, [`${name}AxisLineColor`]: c.inkMuted });
  return {
    darkMode: mode === 'dark',
    background: c.page,
    fontFamily: type.family,
    fontSize: `${type.body}px`,
    ...Object.fromEntries(['primaryColor', 'mainBkg', 'actorBkg', 'attributeBackgroundColorOdd', 'activeTaskBkgColor', 'requirementBackground'].map(name => [name, c.box])),
    ...Object.fromEntries(['primaryBorderColor', 'nodeBorder', 'actorBorder', 'actorLineColor', 'requirementBorderColor'].map(name => [name, c.strong])),
    ...Object.fromEntries(
      ['primaryTextColor', 'secondaryTextColor', 'tertiaryTextColor', 'nodeTextColor', 'textColor', 'noteTextColor', 'actorTextColor', 'signalTextColor', 'stateLabelColor', 'classText', 'taskTextColor', 'taskTextLightColor', 'taskTextDarkColor', 'pieTitleTextColor', 'pieLegendTextColor', 'requirementTextColor'].map(name => [name, c.ink]),
    ),
    ...Object.fromEntries(
      ['titleColor', 'labelTextColor', 'loopTextColor', 'transitionLabelColor', 'specialStateColor', 'innerEndBackground', 'relationLabelColor', 'taskTextOutsideColor'].map(name => [name, c.inkSecondary]),
    ),
    ...Object.fromEntries(['lineColor', 'arrowheadColor', 'defaultLinkColor', 'signalColor', 'transitionColor', 'relationColor', 'archEdgeColor', 'archEdgeArrowColor', 'doneTaskBorderColor'].map(name => [name, c.inkMuted])),
    ...Object.fromEntries(['tertiaryColor', 'clusterBkg', 'labelBoxBkgColor', 'altBackground', 'compositeTitleBackground', 'attributeBackgroundColorEven', 'sectionBkgColor', 'doneTaskBkgColor', 'excludeBkgColor'].map(name => [name, c.tint])),
    ...Object.fromEntries(['tertiaryBorderColor', 'clusterBorder', 'labelBoxBorderColor', 'compositeBorder', 'archGroupBorderColor', 'gridColor', 'pieOuterStrokeColor'].map(name => [name, c.hairline])),
    ...Object.fromEntries(['secondaryColor', 'activationBkgColor', 'sectionBkgColor2', 'taskBkgColor'].map(name => [name, c.washes.accentWash])),
    ...Object.fromEntries(['secondaryBorderColor', 'activationBorderColor', 'taskBorderColor'].map(name => [name, c.washes.accentEdge])),
    ...Object.fromEntries(['edgeLabelBackground', 'compositeBackground', 'relationLabelBackground', 'altSectionBkgColor', 'pieStrokeColor'].map(name => [name, c.page])),
    noteBkgColor: c.washes.warningWash,
    noteBorderColor: c.washes.warningEdge,
    sequenceNumberColor: '#ffffff',
    taskTextClickableColor: c.accent,
    activeTaskBorderColor: c.accent,
    critBkgColor: c.washes.dangerWash,
    critBorderColor: c.washes.dangerEdge,
    todayLineColor: c.danger,
    pieSectionTextColor: onSeries,
    pieOuterStrokeWidth: '1px',
    pieOpacity: '1',
    xyChart: { backgroundColor: c.page, titleColor: c.ink, dataLabelColor: c.ink, ...axis('x'), ...axis('y'), plotColorPalette: c.series.join(',') },
    ...numbered,
  };
}

/** Spacing for each kind of diagram, around text of the page's size. */
export function diagramLayout(type: DiagramType): Record<string, unknown> {
  const { body, small, weight, family } = type;
  const fit = { useMaxWidth: true };
  return {
    flowchart: { curve: 'basis', nodeSpacing: 36, rankSpacing: 44, padding: 12, diagramPadding: 8, subGraphTitleMargin: { top: 8, bottom: 4 }, wrappingWidth: Math.round(body * 12.5), htmlLabels: true, ...fit },
    state: { nodeSpacing: 40, rankSpacing: 44, padding: 8, ...fit },
    class: { nodeSpacing: 40, rankSpacing: 48, padding: 12, ...fit },
    er: { nodeSpacing: 48, rankSpacing: 56, ...fit },
    sequence: {
      ...{ diagramMarginX: 16, diagramMarginY: 12, actorMargin: 52, width: 140, height: 60, boxMargin: 8, boxTextMargin: 6, noteMargin: 10, messageMargin: 40, mirrorActors: true },
      ...{ actorFontSize: body, actorFontWeight: weight, actorFontFamily: family },
      ...{ messageFontSize: body, messageFontWeight: weight, messageFontFamily: family },
      ...{ noteFontSize: small, noteFontWeight: weight, noteFontFamily: family },
      ...{ wrap: true, wrapPadding: 12, labelBoxWidth: 44, labelBoxHeight: 20, ...fit },
    },
    gantt: { fontSize: small, sectionFontSize: small, barHeight: 22, barGap: 6, ...fit },
    journey: fit,
    timeline: fit,
  };
}

/** Everything the renderer is set up with. Nothing in a source may run, link a form or bring styles of its own. */
export function diagramConfig(mode: DiagramMode, type: DiagramType) {
  return {
    theme: 'base' as const,
    themeVariables: diagramVariables(mode, type),
    themeCSS: diagramSheet(mode, type),
    fontFamily: type.family,
    ...diagramLayout(type),
    startOnLoad: false,
    securityLevel: 'strict' as const,
    deterministicIds: true,
    dompurifyConfig: { FORBID_TAGS: ['style', 'form', 'input'] },
  };
}
