# Changesets — Frame Player 2

One file here per change somebody will notice, written with the change: a viewer of Frame Player 2, or an
author of a plugin. `node src-skathi/scripts/set-version.mjs release` (`bun run set-version-v2 release` at
the repository root) turns them into the release's notes and deletes them; pushing that commit to `main` with
its tag `v<VERSION>` releases it.

The frontmatter says what the change is to:

```md
---
"frameplayer": patch
"@frameplayer/plugin": minor
---

Long lists in a plugin's select

A select takes up to 5000 choices, and one with more than 30 gets a field to find one.
```

- `"frameplayer"` is the player. Its changes go into `changelog-v2/<version>.md` and `src-skathi/VERSION`
  takes the next beta. `minor` (or `major`) is listed under **New**, `patch` under **Improvements and fixes**.
- `"@frameplayer/plugin"` is the plugin kit on npm (and the two `bun create` packages, which pin it). Its
  changes go into `src-skathi/plugin-kit/CHANGELOG.md` and the kit takes its next version in all three
  packages; `plugin-kit.yml` publishes it.
- One or both. A change to the kit's package that is not worth a version of its own (a comment, a test
  helper's wording) says `"@frameplayer/plugin": none`: nothing is published for it, and the release records it.
- The first line is the headline (under 80 characters); what follows is one paragraph of detail, and may be
  left out.
- A file with **empty** frontmatter (`---` twice) is the player's release summary: one sentence. At most one.
- Everything here is public: English, no names from the code, no hosts, accounts, machines or people.

`node src-skathi/scripts/set-version.mjs check` (part of `bun run gates` in `src-skathi/app`) checks every
file here, and fails when the kit's published files changed since its last release and no changeset here
names `"@frameplayer/plugin"`. Any pending kit changeset satisfies it, so each change to the kit brings its
own: the check cannot tell which change a changeset describes. With no argument the script says what is released and what is pending.
