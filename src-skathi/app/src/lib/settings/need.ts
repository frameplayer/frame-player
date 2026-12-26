/**
 * The room the settings need, said once.
 *
 * `min` is the smallest box of the sheet itself in which every section is usable in all three languages. It is measured,
 * by the `setwin:audit` step of the settings driver (`dev/settings-drive.ts`), which prints what is cut; a change of the
 * settings' layout is followed by that step. At 522 wide the Russian General page's language switch runs past its card;
 * at 404 high the menu scrolls.
 *
 * `best` is what `Dialog`'s `split` variant grows to, and the size the settings' own window opens at.
 */
export const SETTINGS_NEED = {
  min: { width: 532, height: 414 },
  best: { width: 940, height: 690 },
} as const;

export type SettingsNeed = typeof SETTINGS_NEED;
