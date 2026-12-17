/**
 * Onboarding's steps, pure: which of them a run has, and how a run is walked.
 *
 * The look and the accent in one panel (with the language as a small control of
 * its own), where the viewer comes from (`from`: the player they are used to, as a preset, or
 * version 1 with its data to import), the habits people differ on (a click, the wheel, the home
 * screen, the next file, the time left and the history) already set as that player has them, and
 * what to know before the first film. Version 1's import, chosen on `from`, runs at the last step's
 * button: it takes a setting only where this player still has its default (`import-v1/merge.ts`),
 * so a habit picked on the way is not overwritten, and its restart ends the set-up rather than
 * interrupting it.
 *
 * `import` is the import alone, as the settings open it; a whole run has `from` in its place.
 *
 * The list is decided once, as onboarding opens. A step whose subject the
 * host does not have is not in it at all: a run never stops at a step with
 * nothing to do.
 */

export const ALL_STEPS = ['look', 'from', 'habits', 'done', 'import'] as const;
export type OnboardingStep = (typeof ALL_STEPS)[number];

export interface StepCaps {
  /// The host draws more than one look.
  looks: boolean;
}

/** A whole run's steps. */
export function stepsFor(caps: StepCaps): OnboardingStep[] {
  return ALL_STEPS.filter((step) => {
    if (step === 'import') return false;
    if (step === 'look') return caps.looks;
    return true;
  });
}

/** Where a move by `by` lands: inside the list, whatever was asked. */
export function moveStep(steps: readonly OnboardingStep[], index: number, by: number): number {
  return Math.max(0, Math.min(steps.length - 1, index + by));
}

/// What a key asks of the panel. Null is nobody's: the focused control's own,
/// or not a key of the panel.
export type PanelKey = 'primary' | 'skip' | null;

/**
 * Enter is the panel's primary button, unless it is the focused control's:
 * one reached with the keyboard (`onControl`) is pressed by it as anywhere. A
 * control a mouse click left the focus on is not, or Enter would pick the
 * same card again. Escape leaves.
 */
export function panelKey(code: string, onControl: boolean): PanelKey {
  if (code === 'Enter' || code === 'NumpadEnter') return onControl ? null : 'primary';
  return code === 'Escape' ? 'skip' : null;
}

/**
 * On the Habits step the play/pause key is tried on the sun, as a click is. Space on a panel
 * control the keyboard is on (`onControl`) is that control's own, as Enter is (`panelKey`); the
 * pause's other keys are not a control's and stay the pause's.
 */
export function habitsPauseKey(code: string, onControl: boolean): boolean {
  return !(onControl && code === 'Space');
}
