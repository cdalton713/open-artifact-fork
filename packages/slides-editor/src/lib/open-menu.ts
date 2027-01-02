/** The right-click menu that is open: a paste from the keyboard goes where the menu points, and closes it. */

export interface OpenMenu {
  close: () => void;
  /** The slides it acts on, in deck order. */
  slides?: readonly string[];
}

let current: OpenMenu | undefined;

/** A menu opened. Call the answer when it closes. */
export function menuOpened(menu: OpenMenu): () => void {
  current = menu;
  return () => {
    if (current === menu) current = undefined;
  };
}

/** The slide that pasted slides follow while a slide's menu is open. */
export const menuAnchor = (): string | undefined => current?.slides?.at(-1);

export function closeOpenMenu(): void {
  current?.close();
}
