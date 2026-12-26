/**
 * Onboarding's steps, pure: which of them a run has, and how a run is walked.
 *
 * Version 1's import, chosen on `from`, runs at the last step's button: it takes
 * a setting only where this player still has its default (`import-v1/merge.ts`),
 * so a habit picked on the way is kept, and its restart ends the set-up.
 * `import` is the import alone, as the settings open it.
 *
 * The list is decided once, as onboarding opens, without the steps whose subject
 * the host does not have.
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

/// What a key asks of the panel; null when it is not the panel's.
export type PanelKey = 'primary' | 'skip' | null;

/**
 * Enter is the panel's primary button, unless a control reached with the
 * keyboard (`onControl`) has the focus. A focus left by a mouse click does not
 * count, or Enter would pick the same card again.
 */
export function panelKey(code: string, onControl: boolean): PanelKey {
  if (code === 'Enter' || code === 'NumpadEnter') return onControl ? null : 'primary';
  return code === 'Escape' ? 'skip' : null;
}

/**
 * On the Habits step the play/pause key is tried on the sun. Space on a control the keyboard is on
 * (`onControl`) is that control's own; the pause's other keys stay the pause's.
 */
export function habitsPauseKey(code: string, onControl: boolean): boolean {
  return !(onControl && code === 'Space');
}
