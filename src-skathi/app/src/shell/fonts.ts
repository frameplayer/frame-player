// Skathi loads an `@font-face` when the text needs it, and of a family split by `unicode-range` only the
// subset that covers Latin (measured). Every declared face of the player's own font is loaded once, after the
// page's stylesheets are in; nothing is fetched from outside the payload.
// Not "Han Punctuation", which `app.css` declares from the system's Chinese face (`local()`): an explicit
// load turns those faces to `error` (measured), where Skathi's own matching needs them `unloaded`.
export function loadDeclaredFonts(doc: Document = document, family = 'Onest'): void {
  const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts;
  if (!fonts) return;
  fonts.forEach((face) => {
    if (face.status === 'unloaded' && face.family.replace(/["']/g, '') === family) face.load().catch(() => {});
  });
}
