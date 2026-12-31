/** The page while it is laid out for paper: all of its changes, in the order they build on each other. */

import type { PrintRecords } from '../page/print-pass.ts';
import { documentAndShadows, isWebKit } from './boxes.ts';
import { TextColumns } from './columns.ts';
import { layOutDecks } from './decks.ts';
import { findLists } from './list-growth.ts';
import { OpenLists } from './lists.ts';
import { settleAnimations } from './motion.ts';
import { askedSheetHeight, endsBefore, fitDrawnSheets, fitPageWidth } from './page-width.ts';
import { FoldedPanels } from './panels.ts';
import { LONGEST_SHEET, sizeOnPaper, SPARE_ROOM, type PrintSize } from './paper.ts';
import { revealUnseen } from './reveal.ts';
import { readRules, readShadowRules, type Reading } from './rules.ts';
import { repaintForSafari } from './safari-paint.ts';
import { growMainScrollers, mainScrollers, openScrollers } from './scrollers.ts';
import { layOutSheets } from './sheets.ts';
import { layOutSlideSheets } from './slide-sheets.ts';
import { findSlideshow, type Slideshow } from './slideshow.ts';
import { leaveTextToBrowser, textScaling, type TextScaling } from './text-size.ts';
import { Changes, keepStyleTexts, tried } from './undo.ts';
import { fitWideContent } from './wide.ts';

/** Up to this height lists that scroll inside the page are opened. */
const LONGEST_WITH_LISTS = 480_000;

/** What is printed on: the browser's plain paper, or sheets that are made to fit the page. */
export type Paper = { isPlain: false; height: number } | { isPlain: true; height: number; colors: 'light' | 'system'; isMarginless: boolean };

export class PaperLayout {
  #records: PrintRecords;
  #changes = new Changes();
  /** What is made anew each time the page is laid out. */
  #shadow = new Changes();
  #animations = new Changes();
  #scaledToFit = new Changes();
  #columns = new TextColumns();
  #panels: FoldedPanels;
  #lists: OpenLists;

  /** Set before the page is laid out. */
  paper: Paper = { isPlain: false, height: 0 };
  /** The size of the window that the page was shown in; its height, and the width of the last layout. */
  #windowHeight = 0;
  #width = 0;
  #scaling: TextScaling = { enlarges: false, smallest: 0 };
  /** Elements that do not show from behind. */
  #withBack: Element[] = [];
  #mains = new Set<HTMLElement>();
  #opened = new Set<Element>();
  #slides = new Set<HTMLElement>();
  /** The lists found when the layout began. Null: they stay closed for now. */
  #found: HTMLElement[] | null = null;
  /** The height that the print was given. */
  #given = Infinity;
  #endScrollBack: () => void = () => {};

  constructor(records: PrintRecords) {
    this.#records = records;
    const { Observer } = records;
    this.#panels = new FoldedPanels(Observer, () => {
      if (innerWidth === this.#width) this.refit();
    });
    this.#lists = new OpenLists(this.#changes, this.#panels, Observer);
  }

  get windowHeight(): number {
    return this.#windowHeight;
  }

  /** Something that holds until the page is put back. */
  get changes(): Changes {
    return this.#changes;
  }

  /**
   * Notes how the page is, and changes what holds for the whole print. `sayOver` tells the page that the print is over,
   * once it is as it was. `keepsColors`: it is printed in exactly the colours it has.
   */
  prepare(keepsColors: boolean, sayOver: () => void): void {
    const { history, lightLines, places, grids, transitions } = this.#records;
    const changes = this.#changes;
    this.#records.hold(true);
    const restoreTexts = keepStyleTexts(documentAndShadows);
    changes.add(restoreTexts);
    if (isWebKit()) {
      // Text columns are drawn wrongly when the page changes twice before it is laid out.
      const observer = new MutationObserver(() => void document.body?.offsetHeight);
      observer.observe(document, { attributes: true, characterData: true, childList: true, subtree: true });
      changes.add(() => observer.disconnect());
    }
    transitions.startPass();
    this.#windowHeight = innerHeight;
    this.#scaling = textScaling();
    this.#endScrollBack();
    this.#noteMains();
    const release = places.hold();
    changes.add(() => (this.#endScrollBack = places.restore(() => grids.refresh(true), release)));
    changes.add(sayOver);
    changes.add(restoreTexts);
    const { style, offsetHeight } = document.documentElement;
    const fillsWindow = Math.abs(offsetHeight - this.#windowHeight) <= 1;
    const written = { 'scrollbar-width': 'none', ...(keepsColors && { 'print-color-adjust': 'exact' }), ...(fillsWindow && { height: `${this.#windowHeight}px` }) };
    for (const [name, value] of Object.entries(written)) {
      const before = style.getPropertyValue(name);
      changes.add(() => style.setProperty(name, before));
      style.setProperty(name, value);
    }
    transitions.settle();
    tried(() => (this.#withBack = revealUnseen(changes, history)));
    changes.add(() => this.#animations.undo());
    changes.add(() => this.#columns.fold());
    lightLines.darkenOnPaper(changes);
    repaintForSafari(changes, transitions);
    const medium = matchMedia('print');
    changes.listen(medium, 'change', () => {
      if (medium.matches) this.refit();
    });
  }

  /** Lays the page out for the first time, and tells it that it is printed. */
  begin(): void {
    const { paper } = this;
    this.#noteMains();
    const lists = paper.isPlain ? findLists() : null;
    if (paper.isPlain) fitPageWidth(this.#changes, paper.height, this.#scaling.enlarges, (changes) => this.#read('print', changes));
    this.lay();
    // The page hears of the print with the columns it knows.
    this.#columns.fold();
    dispatchEvent(new Event('beforeprint'));
    this.#columns.unfold(new Set(), false);
    this.#found = lists;
  }

  /** Lays the page out as it is now. It may have changed since the last time, or load more. */
  lay(): void {
    const changes = this.#changes;
    const { grids } = this.#records;
    const windowHeight = this.#windowHeight;
    this.#lists.close();
    this.#width = innerWidth;
    this.#panels.look();
    this.#read('print', changes);
    this.#columns.unfold(this.#mains, true);
    this.#animations.undo();
    tried(() => settleAnimations(this.#withBack, this.#animations));
    readShadowRules(windowHeight, this.#shadow);
    if (this.#scaling.enlarges) leaveTextToBrowser(changes);
    if (this.paper.isPlain) {
      const letters = document.body.innerText.length;
      fitWideContent(changes, windowHeight, letters, this.#scaling);
      layOutDecks(changes, windowHeight, letters, this.#slides);
    }
    growMainScrollers(this.#mains, changes, windowHeight, this.#panels);
    this.#open(changes, this.#opened);
    // Some of them only hold something back now.
    growMainScrollers(this.#mains, changes, windowHeight, this.#panels);
    grids.refresh();
    if (!this.#found) return;
    this.#lists.grow(this.#found, windowHeight, LONGEST_WITH_LISTS);
    this.#lists.watchRefills();
  }

  /** The page draws charts at the size they have now. */
  get isChartDue(): boolean {
    return this.#lists.isChartDue;
  }

  /** Cuts the page into sheets once it has settled. `isLate`: it has not, but there is no more time. */
  cut(isLate: boolean): PrintSize {
    const { height: paper, isPlain } = this.paper;
    const changes = this.#changes;
    this.#lists.stopWatching();
    const cuts = new Changes();
    const cut = () => layOutSheets(cuts, this.#slides, this.#lists.grown, { longest: isPlain ? LONGEST_SHEET : Infinity, paper });
    let sheets = cut();
    if (this.#panels.any && (sheets.sheet < sheets.height || isLate || this.#panels.areMoving)) {
      // Panels that open on paper would move what stands on the sheets.
      cuts.undo();
      this.#panels.letGo();
      this.#open(changes, this.#opened);
      sheets = cut();
    }
    changes.absorb(cuts);
    if (isPlain && sheets.sheet === sheets.height) sheets = fitDrawnSheets(sheets.height, changes) ?? sheets;
    const openHeight = this.#panels.heightOnceOpen(changes, (trial) => this.#open(trial, new Set()));
    const endsWithin = [askedSheetHeight(paper), paper].find((height) => sheets.height > height && endsBefore(height));
    const hasRoundedWidth = document.documentElement.getBoundingClientRect().width % 1 !== 0;
    const isMarginless = this.paper.isPlain && this.paper.isMarginless;
    const size = sizeOnPaper({ ...sheets, paper, isPlain, isMarginless, endsWithin, openHeight, hasRoundedWidth });
    this.#lists.holdHeights(hasRoundedWidth ? SPARE_ROOM : 1);
    return size;
  }

  /**
   * Lays a deck out with each slide on a sheet of this height, or of up to `longest` when a slide needs more. The result:
   * the height of a sheet, or 0 when the deck can not be shown this way.
   */
  laySlides(show: Slideshow, height: number, longest: number): number {
    const steps = new Changes();
    this.#animations.undo();
    const drawsItself = document.querySelector('canvas') === null;
    // The page sizes itself for the print, and again when all is as it was.
    const sayResize = (): void => void dispatchEvent(new Event('resize'));
    if (drawsItself) steps.add(sayResize);
    this.#read('screen', steps, height);
    steps.force(document.documentElement, { 'print-color-adjust': 'exact', display: 'block', margin: '0', padding: '0', border: '0' });
    if (drawsItself) sayResize();
    // It may depend on the height of the window.
    steps.sheet(`html{font-size:${getComputedStyle(document.documentElement).fontSize}!important}`);
    const now = show.slides.every((slide) => slide.isConnected) ? show : findSlideshow();
    let needed = 0;
    tried(() => {
      if (now) needed = layOutSlideSheets(now, height, height >= longest, steps);
    });
    const isTooLong = needed > height + 8 && height < longest;
    if (needed > 0 && !isTooLong) {
      this.#changes.absorb(steps);
      return height;
    }
    steps.undo();
    if (needed === 0) return 0;
    const next = Math.min(needed, longest);
    return this.laySlides(show, next, next);
  }

  /** What `ask` says with the page's rules read as on the screen. */
  onScreen<T>(ask: () => T): T {
    const trial = new Changes();
    this.#read('screen', trial);
    try {
      return ask();
    } finally {
      trial.undo();
    }
  }

  /** The print has got this height, and the frame with it. */
  give(height: number): void {
    this.#given = height;
    this.refit();
  }

  /** The page may have another width: panels may have opened, and the page may be longer than its print. */
  refit(): void {
    if (this.#panels.look()) this.#open(this.#changes, this.#opened);
    if (!this.#scaledToFit.any && !this.#panels.someOpen) return;
    this.#scaledToFit.undo();
    const { documentElement: root, body } = document;
    const top = body.getBoundingClientRect().top + scrollY;
    const height = Math.max(root.scrollHeight - top, body.scrollHeight);
    const room = Math.max(this.#given, innerHeight) - top;
    if (height > room + 1) this.#scaledToFit.force(body, { transform: `scale(${Math.min(1, room / height)})`, 'transform-origin': '0 0', 'transition-property': 'none' });
  }

  /** Puts the page back as it was. */
  undo(): void {
    this.#given = Infinity;
    this.#scaledToFit.undo();
    this.#lists.reset();
    this.#shadow.undo();
    this.#panels.letGo();
    this.#changes.undo();
    this.#found = null;
    for (const set of [this.#mains, this.#opened, this.#slides]) set.clear();
    this.#records.hold(false);
  }

  #noteMains(): void {
    for (const box of mainScrollers(this.#windowHeight)) this.#mains.add(box);
  }

  #open(changes: Changes, opened: Set<Element>): void {
    openScrollers(changes, opened, (box) => this.#lists.isHeld(box));
  }

  #read(medium: 'print' | 'screen', changes: Changes, height = this.#windowHeight): void {
    const reading: Reading = { height, medium, ...(this.paper.isPlain && { colors: this.paper.colors }) };
    readRules(document, reading, changes);
    this.#records.transitions.settle();
    this.#records.grids.refresh();
  }
}
