/** A host that says whether people from outside can open the board, or have changed it. */
export interface OutsidersHost {
  outsiders?(): Promise<boolean>;
  onOutsiders?(listener: (outsiders: boolean) => void): () => void;
}

/**
 * Follows the host's word through `set`, starting at undefined: not known. It stays that way when the first answer
 * fails, until the host tells of a change. A host that cannot say leaves the board as the person's own: `set` is
 * never called.
 */
export function hearOutsiders(host: OutsidersHost | undefined, set: (outsiders: boolean | undefined) => void): () => void {
  if (!host?.outsiders || !host.onOutsiders) return () => {};
  let current = true;
  let heard = false;
  set(undefined);
  const stop = host.onOutsiders((outsiders) => {
    heard = true;
    if (current) set(outsiders);
  });
  // An answer that comes after a newer event is old.
  host.outsiders().then((outsiders) => {
    if (current && !heard) set(outsiders);
  }, () => {});
  return () => {
    current = false;
    stop();
    set(false);
  };
}
