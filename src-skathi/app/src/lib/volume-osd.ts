import { t } from './i18n.svelte';
import { dismissOsd, osdSeq, showOsd } from './osd.svelte';
import { volumeTipUp } from './tooltip.svelte';

/// The last volume popup, for taking it down.
let raised = -1;

/// The popup of a volume change, the player's and the television's. The slider's tooltip up shows the number
/// already: then none is raised, and one still standing from a key press goes, since its number is the old one.
export function showVolumeOsd(percent: number, progress: number) {
  if (volumeTipUp()) {
    dismissOsd(raised);
    return;
  }
  showOsd(t('osd.volume', { value: Math.round(percent) }), { progress });
  raised = osdSeq();
}
