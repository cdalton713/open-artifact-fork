/**
 * The slide a finger that went across asks for: 1 for the next one (the finger
 * went left), -1 for the one before, 0 when it was slow, short or steep. The
 * HTML export carries it as text, so it uses nothing from outside.
 */
export function swipeTurn(dx: number, dy: number, ms: number): -1 | 0 | 1 {
  const across = Math.abs(dx);
  if (ms > 700 || across < 40 || across < Math.abs(dy) * 1.2) return 0;
  return dx < 0 ? 1 : -1;
}
