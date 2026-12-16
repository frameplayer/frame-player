/**
 * Calls `write` with a list's JSON now and whenever anything in it changes, until the returned function
 * is called. `list.push(…)` on a `$state` list changes no variable, so Svelte sets the attribute once and
 * never again; the change is in the entries, and here they are read.
 */
export function follow(list, write) {
  return $effect.root(() => {
    $effect.pre(() => write(JSON.stringify(list)));
  });
}
