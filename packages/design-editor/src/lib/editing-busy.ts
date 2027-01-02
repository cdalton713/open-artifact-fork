/** Whether a change to the design would land under someone's hands: words being typed, or something being moved. */
export function editingBusy(at: { gesture: unknown; textEdit: unknown; dragging: boolean }): boolean {
  return at.gesture !== null || at.textEdit !== null || at.dragging;
}
