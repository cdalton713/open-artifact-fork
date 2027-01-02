/**
 * The rendering of one live block, kept in step with its source. While a source is broken, its last good drawing stays,
 * faded; while someone is typing in a diagram's source, a mistake on the way leaves the drawing as it was, and is told
 * quietly.
 */
import { uiText } from '@openartifactsai/ui/language';
import { playArrival, waitingBox } from './arrival.ts';
import { diagramWidth, watchClip } from './diagram-size.ts';
import type { LiveKind } from './languages.ts';
import { EMPTY_TEXT, type LiveResult, diagramMode, diagramsState, formulasReady, loadFormulas, renderDiagram, renderNow } from './live.ts';
import type { ErrorPlace } from './render-error.ts';

/** Typing pauses this long before a diagram is drawn again. */
const DIAGRAM_DELAY = 150;

export interface DrawingInput {
  kind: LiveKind;
  source: string;
  /** Some of the source is a suggestion still waiting. */
  pending: boolean;
  /** The source shows. */
  open: boolean;
  /** The caret is in the source and the text has the keyboard. */
  typing: boolean;
}

/** `held`: a mistake while typing; the drawing is the one from before it. `broken`: the source can't be drawn. */
export type DrawingState = 'drawn' | 'empty' | 'waiting' | 'held' | 'broken';

interface Drawn {
  kind: LiveKind;
  source: string;
  html: string;
  mode: string;
  pending: boolean;
}

/** Diagrams drawn lately: one that is drawn again elsewhere (a block moved, a tab opened again) is there at once. */
const KEPT = 6;
let kept: Array<{ source: string; mode: string; html: string }> = [];

const keep = (source: string, mode: string, html: string): void => {
  kept = [...kept.filter(each => each.source !== source || each.mode !== mode).slice(1 - KEPT), { source, mode, html }];
};

export class LiveDrawing {
  state: DrawingState = 'empty';
  /** What is wrong with the source, and where. */
  message = '';
  at: ErrorPlace | null = null;
  /** The diagram drawn now. */
  diagram: SVGSVGElement | null = null;
  /** Counts what the pane has shown, so marks on one drawing are not taken for marks on the next. */
  shows = 0;
  private input: DrawingInput | null = null;
  /** What the pane shows, when it is the drawing of the source as it is. */
  private shown: Drawn | null = null;
  /** The drawing to fall back on, from before the source was opened. */
  private good: Drawn | null = null;
  /** The last diagram drawn while typing. */
  private last: Drawn | null = null;
  private failed: { kind: LiveKind; source: string } | null = null;
  private running: { source: string; mode: string } | null = null;
  private version = 0;
  private timer = 0;
  private unwatch: (() => void) | null = null;
  private readonly block: HTMLElement;
  private readonly pane: HTMLElement;
  private readonly changed: () => void;

  constructor(block: HTMLElement, pane: HTMLElement, changed: () => void) {
    this.block = block;
    this.pane = pane;
    this.changed = changed;
  }

  /** The source to go back to from a broken one, if there is one that was drawn. */
  get revertTo(): string | null {
    const { good, input } = this;
    return this.state === 'broken' && good && good.kind === input?.kind && !good.pending && !input.pending ? good.source : null;
  }

  draw(input: DrawingInput): void {
    const before = this.input;
    this.input = input;
    const { good } = this;
    if (good && input.pending) good.pending = true;
    else if (good?.pending && good.source === input.source) good.pending = false;
    if (!input.source.trim()) {
      this.stop();
      this.shown = this.failed = null;
      this.show(null);
      this.note(EMPTY_TEXT[input.kind]);
      this.set('empty');
      return;
    }
    // Leaving a source with a mistake in it draws again, which then says so.
    if (this.state === 'held' && !input.typing) this.failed = null;
    if (this.failed?.kind === input.kind && this.failed.source === input.source) {
      this.stop();
      return;
    }
    if (input.kind !== 'mermaid') {
      this.stop();
      this.drawNow(input);
      return;
    }
    const typed = before?.kind === 'mermaid' && before.source !== input.source && (this.shown || this.good);
    if (!typed) {
      // A pause already under way keeps its turn.
      if (!this.timer) this.drawDiagram(input);
      return;
    }
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      if (this.input?.kind === 'mermaid' && this.input.source.trim()) this.drawDiagram(this.input);
    }, DIAGRAM_DELAY);
  }

  /** The page turned light or dark: a diagram's colours are part of its drawing. */
  retheme(): void {
    if (this.input?.kind !== 'mermaid' || !this.input.source.trim()) return;
    if (this.failed && this.good && this.good.kind === 'mermaid' && this.good.mode !== diagramMode()) {
      const { good } = this;
      const version = ++this.version;
      void renderDiagram(good.source, this.block).then(result => {
        if (version !== this.version || !result?.ok || !this.failed) return;
        this.good = { ...good, html: result.html, mode: diagramMode() };
        this.show(this.good);
      });
      return;
    }
    this.drawDiagram(this.input);
  }

  destroy(): void {
    this.stop();
    this.version++;
    this.unwatch?.();
  }

  private stop(): void {
    window.clearTimeout(this.timer);
    this.timer = 0;
    if (this.running) this.version++;
    this.running = null;
  }

  private set(state: DrawingState, message = '', at: ErrorPlace | null = null): void {
    this.state = state;
    this.message = message;
    this.at = at;
    const set = (name: string, on: boolean) => this.block.toggleAttribute(name, on);
    set('data-empty', state === 'empty');
    if (state !== 'waiting') set('data-waiting', false);
    set('data-held', state === 'held');
    set('data-broken', state === 'broken');
    set('data-stale', state === 'broken' && this.good?.kind === this.input?.kind && this.good !== null);
    this.changed();
  }

  private drawNow({ kind, source, open, pending }: DrawingInput): void {
    if (kind === 'mermaid') return;
    if (kind === 'latex' && !formulasReady()) {
      this.wait(uiText('Loading formula renderer…'));
      const version = ++this.version;
      loadFormulas().then(
        () => {
          if (version === this.version && this.input?.kind === 'latex') this.draw(this.input);
        },
        () => {
          if (version === this.version) this.fail({ message: uiText('Couldn’t load the formula renderer.'), at: null });
        },
      );
      return;
    }
    if (this.shown?.kind === kind && this.shown.source === source) return;
    const result = renderNow(kind, source);
    if (!result.ok) this.fail(result);
    else if (!result.html) {
      this.shown = this.failed = null;
      this.show(null);
      this.note(EMPTY_TEXT[kind]);
      this.set('empty');
    } else this.succeed({ kind, source, html: result.html, mode: '', pending }, open);
  }

  private drawDiagram({ source, open, pending }: DrawingInput): void {
    const mode = diagramMode();
    if (this.shown?.kind === 'mermaid' && this.shown.source === source && this.shown.mode === mode) {
      this.stop();
      this.block.removeAttribute('data-stale');
      return;
    }
    if (this.running?.source === source && this.running.mode === mode) return;
    const again = !this.good && !this.running ? kept.find(each => each.source === source && each.mode === mode) : undefined;
    if (again) {
      this.succeed({ kind: 'mermaid', source, html: again.html, mode, pending }, open);
      return;
    }
    const version = ++this.version;
    this.running = { source, mode };
    if (this.shown?.kind === 'mermaid' || this.good?.kind === 'mermaid') this.block.setAttribute('data-stale', '');
    else this.wait(diagramsState() === 'ready' ? uiText('Rendering diagram…') : uiText('Loading diagram renderer…'));
    void renderDiagram(source, this.block).then(result => {
      if (version !== this.version || this.input?.kind !== 'mermaid') return;
      this.running = null;
      if (result === null) {
        this.wait(uiText('Diagram preview unavailable — the diagram renderer couldn’t be loaded. Use Source to read the diagram text.'));
        return;
      }
      if (result.ok) {
        keep(source, mode, result.html);
        this.succeed({ kind: 'mermaid', source, html: result.html, mode, pending: this.input.pending }, this.input.open);
        return;
      }
      if (this.input.open && this.input.typing && this.last?.mode === mode) {
        this.failed = { kind: 'mermaid', source };
        if (this.pane.firstElementChild !== this.diagram || !this.diagram) this.show(this.last);
        this.shown = null;
        this.set('held', result.message, result.at);
        return;
      }
      this.fail(result);
    });
  }

  private succeed(drawn: Drawn, open: boolean): void {
    if (!open || this.good?.kind !== drawn.kind || (this.good.pending && !this.input?.pending)) this.good = { ...drawn };
    if (drawn.kind === 'mermaid') this.last = drawn;
    this.shown = drawn;
    this.failed = null;
    const box = this.block.dataset.waiting === 'box' && !open ? waitingBox(this.block, this.pane) : null;
    this.show(drawn);
    this.set('drawn');
    if (box) playArrival(this.block, this.pane, box);
  }

  private fail({ message, at }: Omit<Extract<LiveResult, { ok: false }>, 'ok'>): void {
    const { input, good } = this;
    if (!input) return;
    this.failed = { kind: input.kind, source: input.source };
    this.shown = null;
    if (good?.kind === input.kind) this.show(good);
    else {
      this.show(null);
      const text = document.createElement('span');
      text.className = 'code-block-unread';
      text.textContent = input.source;
      this.pane.replaceChildren(text);
    }
    this.set('broken', message, at);
  }

  private wait(words: string): void {
    // Nothing was drawn of the block yet: a box stands for the drawing (code.css).
    const first = this.state === 'waiting' ? this.block.dataset.waiting === 'box' : this.input?.open === false && !this.good && !this.failed;
    this.block.dataset.waiting = first ? 'box' : '';
    this.shown = this.failed = null;
    this.show(null);
    this.note(words);
    this.set('waiting');
  }

  private note(words: string): void {
    this.pane.textContent = words;
  }

  private show(drawn: Drawn | null): void {
    this.shows++;
    this.unwatch?.();
    this.unwatch = null;
    this.diagram = null;
    this.block.style.removeProperty('--drawn-width');
    if (!drawn) return;
    this.pane.innerHTML = drawn.html;
    if (drawn.kind === 'mermaid') {
      const svg = this.pane.querySelector<SVGSVGElement>(':scope > svg');
      if (!svg) return;
      this.diagram = svg;
      const width = diagramWidth(svg.getAttribute('viewBox'), svg.getAttribute('style'));
      if (width) this.block.style.setProperty('--drawn-width', `${width}px`);
      this.unwatch = watchClip(this.pane, svg);
    } else if (drawn.kind === 'csv') this.measureTable();
  }

  /** A table asks for the width its cells take on one line each. */
  measureTable(): void {
    const table = this.pane.querySelector<HTMLElement>(':scope > table');
    if (this.input?.kind !== 'csv' || !table) return;
    const { width } = table.style;
    table.style.width = 'max-content';
    const natural = table.offsetWidth;
    table.style.width = width;
    if (natural) this.block.style.setProperty('--drawn-width', `${natural}px`);
    this.unwatch ??= watchClip(this.pane, table);
  }
}
