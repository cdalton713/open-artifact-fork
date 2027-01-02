import type { PageLabels } from './page-tools.ts';

/** Which way the show can still go: the bar's buttons are dimmed where it cannot. */
export interface WaysOn {
  back: boolean;
  forward: boolean;
}

/** Whether a step back or forward from here does anything. `lead`: steps the slide plays by itself as it appears. */
export function waysOn(at: { slide: number; slides: number; done: number; steps: number; lead: number; repeat: boolean; clipWaits: boolean }): WaysOn {
  return {
    back: at.slide > 0 || at.done > at.lead,
    forward: at.repeat || at.clipWaits || at.done < at.steps || at.slide < at.slides - 1,
  };
}

/**
 * The bar at the foot of the page: a step back, the place in the deck, a
 * step on, and a notice above them. This function travels inside a saved web
 * page. All dependencies are arguments.
 */
export function createPageBar(words: PageLabels, turn: (way: -1 | 1) => void) {
  const bar = document.createElement('div');
  bar.className = 'open-artifacts-bar';
  const notice = document.createElement('div');
  notice.className = 'open-artifacts-notice';
  notice.setAttribute('role', 'alert');
  const place = document.createElement('span');
  place.setAttribute('aria-hidden', 'true');
  let pressed = false;
  let timer = 0;

  function arrow(name: string, way: -1 | 1, line: string) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', name);
    button.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="' + line + '"/></svg>';
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-disabled') !== 'true') turn(way);
    });
    return button;
  }
  const back = arrow(words.previous, -1, 'M10 3 5 8l5 5');
  const forward = arrow(words.next, 1, 'm6 3 5 5-5 5');
  bar.append(notice, back, place, forward);
  document.body.append(bar);

  function say(text: string) {
    notice.textContent = text;
  }
  function hide() {
    clearTimeout(timer);
    bar.classList.remove('open-artifacts-show');
  }
  function show(ms: number) {
    clearTimeout(timer);
    bar.classList.add('open-artifacts-show');
    document.body.classList.remove('open-artifacts-idle');
    timer = window.setTimeout(() => {
      if (bar.matches(':hover')) return;
      hide();
      document.body.classList.add('open-artifacts-idle');
    }, ms);
  }
  // What the slide has under the bar stays in reach, unless the bar itself was just used there.
  function covers(x: number, y: number) {
    const box = bar.getBoundingClientRect();
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) {
      pressed = false;
      return false;
    }
    return !pressed && document.elementsFromPoint(x, y).some(found => !bar.contains(found) && found.matches('a,button,iframe,video[controls],[role=link]'));
  }

  // The mouse leaves the keyboard focus where it was.
  bar.addEventListener('mousedown', event => {
    event.preventDefault();
    pressed = true;
  });
  bar.addEventListener('mouseleave', () => { if (bar.classList.contains('open-artifacts-show')) show(2000); });
  document.addEventListener('mousemove', event => {
    if (!event.movementX && !event.movementY) return;
    if (covers(event.clientX, event.clientY)) hide();
    else show(2000);
  });
  // Ahead of the key or click itself, which may bring the next notice.
  for (const kind of ['keydown', 'click']) window.addEventListener(kind, () => say(''), true);

  return {
    show, say,
    contains: (target: Node) => bar.contains(target),
    at(text: string, ways: WaysOn) {
      place.textContent = text;
      back.setAttribute('aria-disabled', String(!ways.back));
      forward.setAttribute('aria-disabled', String(!ways.forward));
    },
  };
}
