// Imported by `main.ts` before the shell and the page: an import from version 1 asked for before the restart
// is merged into the stores here, while no module has read one yet (`lib/import-v1/pending.ts`).
import { applyPending } from '$lib/import-v1/pending';

applyPending();
