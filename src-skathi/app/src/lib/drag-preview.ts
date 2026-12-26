/** The seek preview while the seekbar is held: the pure part of `seekbar.svelte.ts`'s setting. */

/// Whether the hover preview stays up while the seekbar's knob is dragged. Off, a held bar has
/// none, and after a release it comes back at the next move over the bar (`seek.held`). Precise
/// seeking's hint is not the preview and stays. Stored as `0` only: anything else is on.
export function loadDragPreview(stored: string | null): boolean {
  return stored !== '0';
}

export function previewShown(open: boolean, held: boolean, dragPreview: boolean): boolean {
  return open && (dragPreview || !held);
}
