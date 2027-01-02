/**
 * Pictures and videos dropped together are decoded a few at a time, so a
 * folder of large photos does not fill the memory at once. The rest wait in
 * the order they came. One that takes very long keeps going, but stops
 * holding the others back.
 */

const DECODES_AT_ONCE = 6;
const LONGEST_TURN_MS = 20_000;

let decoding = 0;
const waiting: Array<() => void> = [];

/** Runs `decode` once there is room for it, with its result or its error. */
export async function decodeInTurn<T>(decode: () => Promise<T>): Promise<T> {
  if (decoding < DECODES_AT_ONCE) decoding += 1;
  else await new Promise<void>((start) => waiting.push(start));
  let holding = true;
  const makeRoom = (): void => {
    if (!holding) return;
    holding = false;
    const next = waiting.shift();
    if (next) next();
    else decoding -= 1;
  };
  const overdue = setTimeout(makeRoom, LONGEST_TURN_MS);
  try {
    return await decode();
  } finally {
    clearTimeout(overdue);
    makeRoom();
  }
}
