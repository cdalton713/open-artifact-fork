/** What the editor does differently on an iPad or iPhone, which may call itself a Mac. */

export interface TouchDevice {
  platform: string;
  maxTouchPoints: number;
}

export function isTouchApple({ platform, maxTouchPoints }: TouchDevice): boolean {
  const name = platform.toLowerCase();
  return maxTouchPoints > 1 && ['ipad', 'iphone', 'mac'].some((family) => name.includes(family));
}

/** The command that deletes a selection. On an iPad or iPhone `delete` takes one character more. */
export function deleteCommand(device: TouchDevice): 'delete' | 'forwardDelete' {
  return isTouchApple(device) ? 'forwardDelete' : 'delete';
}
