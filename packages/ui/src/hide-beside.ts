/**
 * Keeps what lies beside an open modal dialog hidden from screen readers.
 *
 * Base UI hides it once, as the dialog opens, and spares only elements with `aria-live`. What is added to the page
 * later is hidden here in the same way, and the other places that speak up (status, alert, log) are let be heard.
 */
const SPEAKS = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
const LEFT_ALONE = `${SPEAKS}, dialog, [role="dialog"], [role="alertdialog"], [popover], [data-base-ui-portal]`;
const HIDDEN = '[aria-hidden="true"], [inert]';
const EDITED = '[contenteditable]:not([contenteditable="false"])';
const NOT_CONTENT = 'script, style, link, template';

/** For each page with dialogs open over it: what it hides by itself, and how many dialogs. */
const covered = new WeakMap<Document, { readonly hidden: ReadonlySet<Element>; dialogs: number }>();

/** What the page itself hides from screen readers, apart from what open popups hide: read it before the dialog opens. */
export function hiddenByPage(page: Document): ReadonlySet<Element> {
  return covered.get(page)?.hidden ?? new Set(page.querySelectorAll('[aria-hidden="true"]:not([data-base-ui-inert]), [inert]'));
}

/** Starts hiding what lies beside the dialog in `portal`; `before` is {@link hiddenByPage} as it opened. Returns the function that undoes it. */
export function hideBeside(portal: Element, before: ReadonlySet<Element>): () => void {
  const page = portal.ownerDocument;
  const View = page.defaultView;
  if (!View) return () => {};
  const veiled = new Set<Element>();
  /** Boxes shown because of something in them: what is added to one is judged by itself. */
  const opened = new Set<Element>();
  /** Hiding what holds the focus would leave its reader nowhere: it waits until the focus moves on. */
  const spared = new Set<Element>();
  const cover = covered.get(page) ?? { hidden: before, dialogs: 0 };
  cover.dialogs += 1;
  covered.set(page, cover);

  const open = (box: Element): void => {
    opened.add(box);
    for (const child of Array.from(box.children)) veil(child);
  };
  const veil = (element: Element): void => {
    if (element === portal || element.matches(`${HIDDEN}, ${LEFT_ALONE}, ${NOT_CONTENT}`)) return;
    if (element.contains(portal)) return open(element);
    if (!element.matches(EDITED) && element.querySelector(LEFT_ALONE) !== null) return open(element);
    if (element.contains(page.activeElement)) return void spared.add(element);
    element.setAttribute('aria-hidden', 'true');
    veiled.add(element);
  };
  /** Lets `element` be heard: shows the boxes around it that were hidden with the page, and hides the rest of each. */
  const unveil = (element: Element): void => {
    const around: Element[] = [];
    for (let at: Element | null = element; at !== null && at !== page.body; at = at.parentElement) around.unshift(at);
    if (around.some((box) => box === portal || before.has(box) || (box !== element && box.matches(EDITED)))) return;
    for (const box of around) {
      if (box.getAttribute('aria-hidden') !== 'true') continue;
      box.removeAttribute('aria-hidden');
      veiled.delete(box);
      if (box !== element) open(box);
    }
  };
  const speakersIn = (element: Element): Element[] => [...(element.matches(SPEAKS) ? [element] : []), ...Array.from(element.querySelectorAll(SPEAKS))];

  const onAdded = (node: Node, target: Node): void => {
    if (!(node instanceof View.Element) || !node.isConnected) return;
    speakersIn(node).forEach(unveil);
    if (opened.has(target as Element)) veil(node);
  };
  speakersIn(page.body).forEach(unveil);
  open(page.body);
  const changes = new View.MutationObserver((records) => {
    for (const { target, addedNodes } of records) {
      if (portal.contains(target)) continue;
      for (const node of Array.from(addedNodes)) onAdded(node, target);
      // Base UI may hide the page after this has started.
      const box = target as Element;
      if (box.getAttribute('aria-hidden') === 'true' && !veiled.has(box)) speakersIn(box).forEach(unveil);
    }
  });
  changes.observe(page.body, { childList: true, subtree: true, attributeFilter: ['aria-hidden'] });
  const onFocus = (): void => {
    const waiting = [...spared];
    spared.clear();
    for (const element of waiting) if (element.isConnected) veil(element);
  };
  page.addEventListener('focusin', onFocus);
  return () => {
    page.removeEventListener('focusin', onFocus);
    changes.disconnect();
    cover.dialogs -= 1;
    if (cover.dialogs === 0) covered.delete(page);
    for (const element of veiled) element.removeAttribute('aria-hidden');
  };
}
