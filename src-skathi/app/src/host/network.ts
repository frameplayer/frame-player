// The connection, as the OS describes it: Skathi's `skathi:network` (the `network` feature of Cargo.toml).
import { network } from 'skathi:network';

/** Billed by use, roaming, or over its data limit. Unknown is not. */
export function costlyConnection(): boolean {
  try {
    return network.metered === true || network.roaming === true || network.overDataLimit === true;
  } catch {
    return false;
  }
}

/** `then` runs when the network comes back or stops being costly. */
export function onConnectionBetter(then: () => void): () => void {
  let costly = costlyConnection();
  let online = network.online;
  const changed = () => {
    const nowCostly = costlyConnection();
    const nowOnline = network.online;
    if ((nowOnline && !online) || (costly && !nowCostly && nowOnline)) then();
    costly = nowCostly;
    online = nowOnline;
  };
  network.addEventListener('change', changed);
  network.addEventListener('online', changed);
  return () => {
    network.removeEventListener('change', changed);
    network.removeEventListener('online', changed);
  };
}

export function onConnectionChange(then: () => void): () => void {
  try {
    network.addEventListener('change', then);
  } catch {
    return () => {};
  }
  return () => network.removeEventListener('change', then);
}
