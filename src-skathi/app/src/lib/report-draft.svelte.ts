/**
 * What the viewer has put into the issue report, and what came of sending it, outside the dialog: the
 * settings can move between their own window and the player's sheet while it is open (`SettingsHost`),
 * and the move makes a new dialog. Cleared only when the report is closed (`closeReport`). A leaf:
 * `overlays.svelte.ts`, which everything imports, clears it.
 */

import type { FeedbackKind } from './report-text';

class ReportDraft {
  kind = $state<FeedbackKind>('problem');
  message = $state('');
  email = $state('');
  /** The intake's id once it answered ('' for an answer without one): the same words are not sent twice. */
  sentId = $state<string | null>(null);
  /** The host's word for a failure, kept until the next try. */
  sendError = $state<string | null>(null);
  /** The file the report was saved to, which the issue button names. */
  savedAs = $state<string | null>(null);
  /** Counts the clears: a send answered after the report was closed is not this draft's. */
  round = 0;
}

export const reportDraft = new ReportDraft();

export function clearReportDraft(): void {
  reportDraft.kind = 'problem';
  reportDraft.message = '';
  reportDraft.email = '';
  reportDraft.sentId = null;
  reportDraft.sendError = null;
  reportDraft.savedAs = null;
  reportDraft.round++;
}
