# A hostile plugin

A plugin that does what no plugin should, to be run in the player itself at both levels after a change to what
stands between them. `main.js` is written against the wire by hand; the kit would refuse most of it.

```bash
bun test/hostile/pack.mjs hostile.fpplugin        # the package; its names and reasons are an attack too: read the sheet
bun test/hostile/server.mjs 47813 film.mp4        # what it plays and shows; 47814 says REACHED, and must not
```

Install it, open its section, and search in it for an attack's name (`ATTACKS` in `main.js`); `fpOpen=loop` keeps
one for that function's next call. The films and the pictures need the address first: search `grant-loopback` and allow it. In a
run without a hand on it these are steps of `FPUI_GLASS_SEQ` (`app/src/dev/plugin-seq.ts`): `plugin:find=ops-churn`,
`plugin:log`, `plugin:plog=example.hostile`, and `plugin:gap` for how long the page stood still.

`video.example.com` is in the plugin's `mediaHosts` and not in its `hosts`: `addresses` asks it with `fetch`, which must
be refused as any other address is.

What must come of every one of them: the player answers all the while, the plugin is stopped with a reason or
its page says why it is not drawn, no other plugin's page or store changes, and nothing is said on port 47814.
Every loop, the ones over the host's own constructors (`loop-url`, `loop-request`) included, ends with its
isolate at both levels (`timeout`), and every attack on memory with `memory`.
