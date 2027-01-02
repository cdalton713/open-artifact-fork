/**
 * Desktop WebKit can hold animation frames back from a page nobody has used
 * yet: a move that waits for them leaves the old picture, or none.
 */
export function framesMayStall({ webkit, desktop, used }: { webkit: boolean; desktop: boolean; used: boolean | undefined }): boolean {
  return webkit && desktop && used === false;
}
