// Whether an edit of a "List a plugin" issue withdraws the approval the issue carries now
// (.github/workflows/plugins-approval.yml). The job of an edit runs late, and in between the label may
// have come off and been put back by a maintainer who read the new text: that approval is the newer
// one, and the edit's job must not take it off.
//
//   node plugins/tools/approval.mjs EDITED_AT < labeled-times   # prints "withdraw" or "keep"
//
// `labeled-times` holds, one a line, the times `plugin-approved` was put on the issue (its events'
// `created_at`, ISO 8601 in UTC as GitHub writes them).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * "keep" when the label was last put on after the edit at `editedAt`, "withdraw" otherwise: an approval
 * from the same second as the edit, or with no time that can be read, may predate the text, so it goes.
 */
export function afterEdit(labeledAt, editedAt) {
  const edited = Date.parse(editedAt);
  if (Number.isNaN(edited)) throw new Error(`not a time: ${editedAt}`);
  const last = Math.max(-Infinity, ...labeledAt.map((t) => Date.parse(t)).filter((t) => !Number.isNaN(t)));
  return last > edited ? 'keep' : 'withdraw';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const times = readFileSync(0, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
    console.log(afterEdit(times, process.argv[2] ?? ''));
  } catch (e) {
    console.error(`approval: ${e.message}`);
    process.exit(1);
  }
}
