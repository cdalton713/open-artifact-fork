/** Whether the person is typing somewhere on the page. */

/** Where the focus is looked for: a page, or a shadow tree in it. */
type FocusRoot = Pick<DocumentOrShadowRoot, 'activeElement'>;

/** The focus is in a field that takes text, here or in a shadow tree or frame of the page. A frame that can't be read into counts. */
export function typingIn(root: FocusRoot, accepts: (element: Element) => boolean = textControl): boolean {
  const focused = root.activeElement;
  if (!focused) return false;
  if (focused.shadowRoot?.activeElement) return typingIn(focused.shadowRoot, accepts);
  if (focused.localName === 'iframe') {
    const inside = (focused as HTMLIFrameElement).contentDocument;
    return !inside || typingIn(inside, accepts);
  }
  return accepts(focused);
}

function textControl(focused: Element): boolean {
  return (focused as HTMLElement).isContentEditable || focused.matches('input:read-write, textarea:read-write, [role="textbox"]');
}
