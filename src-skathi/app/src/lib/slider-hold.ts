/// A slider on the bars is held from its press to its release. The release is listened for on the window by
/// capture, and the window's `blur` counts as one: a release outside the window may never arrive, and must not
/// pin the bars up. Returns the way to let go by hand, safe to call twice.
export function holdUntilRelease(target: EventTarget, onRelease: () => void): () => void {
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    target.removeEventListener('pointerup', release, true);
    target.removeEventListener('pointercancel', release, true);
    target.removeEventListener('blur', release);
    onRelease();
  };
  target.addEventListener('pointerup', release, true);
  target.addEventListener('pointercancel', release, true);
  target.addEventListener('blur', release);
  return release;
}
