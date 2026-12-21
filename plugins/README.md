# The plugin catalog

The plugins Frame Player 2 offers by name: one file here per plugin, `plugins/<id>.json`, pointing at
one reviewed release in its author's own repository. The site renders the list at
[frameplayer.app/plugins](https://frameplayer.app/plugins) and publishes it as a signed index, which
the player reads when somebody presses **Install in Frame Player** there. The player installs exactly
the package whose files have the entry's hash, and nothing else.

A plugin does not have to be listed to be used. Anyone can install a package from a file, or by a
link that carries its hash; the player then says on its consent sheet that the plugin was not reviewed.
Being listed means a person read the code, and the player says that instead.

## What may be listed

A plugin is listed when the viewer is entitled to what it plays, and it is clear from the plugin why.
Each entry is one of these:

| `category` | What it is | For example |
|---|---|---|
| `own-server` | The viewer's own server or library: something they run, or an account of their own on a server that holds their files. | A media server at home; a NAS |
| `official-api` | A service's documented API, used as its terms allow, with the viewer's own account where it needs one. | A broadcaster's public catalog with an open API |
| `public-domain` | Works whose copyright has ended or that were given to the public domain. | An archive of silent films |
| `open-licence` | Works published under a licence that allows watching them this way. | Films under a Creative Commons licence |
| `tool` | Plays nothing by itself: it works on what the viewer opens. | Subtitles from the viewer's own folder; a chapter list |

Not listed, whatever the code is like:

- anything that plays, finds or indexes copies the viewer has no right to — scrapers of somebody else's
  site, "free" mirrors of paid services, indexes of releases;
- a plugin that gets past a paywall, a sign-in, a region lock or a technical protection;
- a plugin whose purpose cannot be told from its code and its description;
- a plugin that wears somebody else's logo without their leave (below);
- code that is obfuscated or minified in the repository, or that the release does not match.

### Whose logo it is

A service's real logo or name mark is used only when the plugin is that project's own, or when the
mark's published terms allow such use. Otherwise draw your own: an icon that says what the plugin does
needs nobody's leave. The pull request that lists the plugin says which of these it is and, for a mark
that is not the author's, links to its terms; so does an update that changes the icon. The reviewer
reads them.

Either way the card must not suggest that the service made the plugin or stands behind it, and a plugin
that is not the service's own says in its description that it is unofficial.

## Getting listed

1. **Open an issue** with the form
   [List a plugin](../../../issues/new?template=list-a-plugin.yml). It asks for the repository, the
   plugin's id, what the source is and why a viewer is entitled to use it, the category, every host
   the plugin reaches and the licence. The issue gets the label `plugin-request` by itself.
2. **Wait for approval.** A maintainer of the player reads it and, if it fits the list above, adds
   `plugin-approved`. Only maintainers can. The approval is of the source, not yet of the code, and of
   the issue as it was read: editing its description takes the label off again (`plugins-approval.yml`),
   and a maintainer reads it once more.
3. **Make a release** in your repository: a tag, and the package as one of its assets, made by
   `fp-plugin pack` from the tagged commit (`src-skathi/plugin-kit/README.md`, "Publishing"). The kit
   prints the hash, `sha256:…`.
4. **Open a pull request** here that adds `plugins/<id>.json` (the [schema](schema/entry.schema.json)
   says every field; `fp-plugin catalog check plugins/<id>.json` checks it as CI will). Its
   description names the issue on a line of its own:

   ```
   Listing: #123
   ```

   and the entry says the same number in `listing`. The pull request comes from the person who
   opened the issue, whose login is among the entry's `maintainers`.

   Most of an entry is its package's: `fp-plugin catalog fill plugins/<id>.json`, run from the
   plugin's own folder so that it is the kit the release was packed with (`bunx fp-plugin catalog fill
   <path to the entry>`), writes the kit's commit (`kit`), the version, the API, the hosts (`hosts` and `mediaHosts`), the permissions, the size, the hash, and the words the player shows
   before anything is downloaded — the name and description in each of the package's languages, the
   author, the glyph, the icon's hash and the accent — from the release at `package`. It writes the icon
   itself as `plugins/icons/<id>.png`: commit that with the entry. If the icon is a service's mark, say in
   the description whose it is and link to the terms that allow it ("Whose logo it is" above). You write the rest: the summary, the
   category, what the source is, the repository, the tag and the commit. What the source is (`content`) is
   in English; `contents` may say the same in other languages (`"contents": { "ru": "…", "zh": "…" }`), and
   the plugin's page on the site shows it to who reads in them.

### Screenshots

An entry may show the plugin on its page on the site, with up to 5 pictures. Put the files in
`plugins/screenshots/<id>/` and name them in the entry, in the order they are to be seen, each with a line
that says what it shows (English always, other languages if you have them):

```json
"screenshots": [
  { "file": "home.webp", "alt": { "en": "The start page with films you have begun", "ru": "Начальная страница с начатыми фильмами" } }
]
```

Each is a still WebP, JPEG or PNG, 800 to 3840 pixels wide, 450 to 2400 high, wider than it is high, at most
600 KiB: the player's window as it is, with no frame or words added. The site makes smaller copies and serves
them itself, so a visitor's browser asks nothing of you.

**What is in the picture matters as much as what is in the code.** Show works that may be shown: in the
public domain, under an open licence, or your own. Posters and frames of films somebody else owns are turned
down, also from your own server's library, and so is anything that shows a person's name, address or
server. A screenshot is of the version listed; change them with an update when the plugin looks different. A pull
request that changes nothing but the screenshots needs no new release.

### What the check does

The workflow `plugins.yml` runs for a pull request that touches `plugins/`, and nothing of the
player's runs for it. For each entry added or changed it

- checks the entry against the schema and its file name against its id;
- for a new entry, reads the issue named in `Listing: #N` and asks that it carries `plugin-approved`,
  put on after its description was last edited (an edit the label came before is not approved by it,
  whether or not `plugins-approval.yml` has taken the label off yet), that the pull request's author opened it, and that its form's own answers under "Plugin id" and
  "Repository" are the entry's id and repository, whole (a longer id that begins with it is another
  plugin); for an
  update, that the author is one of the entry's listed `maintainers` (anyone else's update fails, and
  a maintainer of the player decides);
- downloads the package (HTTPS at every hop, at most 16 MiB) and compares its size, the hash of its
  files, and its `plugin.json` (id, version, API, hosts, media hosts, permissions, and the name, description, author,
  glyph, icon and accent, the words in every language of the package) with the entry; an update must be a later version;
- asks that `plugins/icons/<id>.png` is the package's icon byte for byte, and refuses a picture there that no
  entry names: a change to the picture alone, or one that takes it away, checks its entry. An accent with a
  contrast under 3 to 1 with the player's sheet (`#1d1d23`) fails;
- asks that each file the entry names under `screenshots` is in `plugins/screenshots/<id>/` and is a picture of the
  kind above, and that nothing else is there;
- clones the repository at `commit`, checks that `tag` points there and that `folder` is inside it, installs the dependencies
  (every kind `package.json` lists, optional and peer ones included)
  from `bun.lock` with `bun install --frozen-lockfile`, no install scripts and none of the plugin's
  `bunfig.toml` (a plugin with dependencies and no `bun.lock` fails here; another package manager's
  lockfile is not read), rebuilds the package with the plugin kit at the entry's `kit` commit and asks
  for the same hash;
- writes one comment on the pull request: the permissions in the words the player will use, the hosts, those
  the player may load from (`mediaHosts`, which gives its code no access), and, for an update, what changed since the listed version with a
  link to the diff.

Taking `plugin-approved` off the issue before the merge makes the check fail again: `plugins-approval.yml`
re-runs it, and fails where it cannot. Once the re-run has started the check is pending and the merge
waits for its answer; before that, and where the re-run could not be started (the approval workflow's
run says so), the earlier result still shows. That is not an interlock: the maintainer who takes the
label off is the one who would merge, and does not merge before the check has answered again.

### What a reviewer reads

The check is not the review. A maintainer of the player reads the code at `commit` — the diff from
the listed commit for an update — and holds it to the issue: the source is what it said, the hosts are
the ones that source needs, one that serves only video and pictures is in `mediaHosts` rather than
`hosts`, every permission is used for what its reason says. They look at the icon, which the pull request shows:
whose mark it is, that the terms linked allow it, and that neither it nor the words suggest an
endorsement ("Whose logo it is"), and at the screenshots, which are of this plugin and of works that may be shown
("Screenshots"). A reviewer turns down
code they cannot follow, a host nobody explained, a permission the plugin does not need, and a
`summary` or `content` that promises more than the code does.

## Updating a listed plugin

Every update is reviewed by a person; the entry pins the hash of the one release that was. To list a
new version:

1. make the release as in step 3 above;
2. change the entry's `package`, `tag` and `commit`, then run
   `fp-plugin catalog fill plugins/<id>.json`: it writes again everything the package
   decides — the version, the API, the hosts and media hosts, the permissions, the size, the hash, the icon (with `plugins/icons/<id>.png`) and the accent, and the name,
   description, author and glyph in each of the package's languages — so a release that changed its
   words does not leave the old ones in the entry;
3. open a pull request from one of the entry's `maintainers`. No new issue is needed.

Once it is merged, players see the new version within a day and offer it to the viewers who have the plugin. A
viewer who lets the player update plugins by itself gets it without a question only when it asks for nothing new:
another host or permission, an optional one too, waits for their answer.

Nothing does this for you. The plugin template has no workflow that opens these pull requests, and the
kit's agent instructions let an agent suggest the step but not run it unasked. Until the update is
merged, viewers who install from the catalog get the version listed now; a viewer who has a later
version installed is not offered an older one.

## Removal and takedown

**Delisting** is how a plugin leaves the catalog: its file, its picture in `plugins/icons/` and its folder in `plugins/screenshots/` are deleted here by a pull request, and the
next index does not name it. It stays installed where it is installed, and keeps working; the player
does not reach into a viewer's copy for a content dispute.

A plugin is delisted when it no longer fits "What may be listed", when its repository or release is
gone, when its maintainers ask, or when a complaint about it holds.

**Complaints** — a rights holder, a service whose terms a plugin breaks, anyone who thinks a listed
plugin should not be — go to **plugins@frameplayer.app**, with the plugin's id or page and what is
wrong. A complaint is answered, and the plugin's maintainers are told what it says.

**Switching a plugin off remotely is for security only**: code that turns out to harm viewers — that
steals what they type, reaches hosts it does not name, or was replaced by somebody who took over the
repository. That switch is not built yet; when it is, it will be its own signed list and its own
document, and it will never be used for a dispute about content.

## What a catalog link shows

**Install in Frame Player** opens `frameplayer2://plugin/install?catalog=<id>`. For a README, a forum or
a chat, which keep only `http(s)` links, `https://frameplayer.app/plugins/<id>/install` is a page that
opens the same link by itself. The player's first
question already shows the plugin's card — its name, description, author with a picture, icon or glyph,
accent, category, version, the servers it reaches and those the player may load from — and all of it comes from the signed index: the words
are the package's own (the check holds the entry to them), and the author's picture is the repository
owner's, fetched from GitHub once per site build, made a 96 px WebP of at most 64 KiB and published
beside the index with its hash in it. The plugin's icon is published there the same way, from
`plugins/icons/`. Before the viewer presses, the player asks nothing of GitHub, the
author's server or anybody but the site.

A plugin outside the catalog has an address of its own, `https://frameplayer.app/plugins/install#<owner>/<repository>`
(`?github=<owner>/<repository>` in the player): the package in the repository's latest release. The page shows the
repository and nothing else of the author's, says that nobody checked the plugin, and never opens the player by itself.
A repository, or a whole owner (`owner/*`), is taken off that page in `site/src/plugin-blocked.json`, for the reasons a
plugin is taken out of the catalog; the link inside the player is not held by that list.

A link with an address and a hash (`?url=…&hash=sha256:…`) shows only the host it downloads from and
that nobody reviewed it: what a link says of itself is anybody's to write. Its card comes from the
package, after the press, the download and the hash check.

The sheet after the download has two answers for a new plugin, "Install", which leaves it switched off, and "Install
and switch on". Neither stands out. An update keeps the switch the plugin had.

## The index

On a merge to the site's branch the site builds `/plugins/index.json` from these files and signs it:
ed25519 over `"FramePlayer2 plugin index v1\n"` followed by the file's bytes, in
`/plugins/index.json.sig` (`src-skathi/scripts/plugin-index.mjs`). The player accepts the index only
with a signature from a key in `src-skathi/plugin-index-keys.txt`, and only with a `sequence` no lower
than the last it accepted. It says **From the catalog** on the consent sheet only when the package's
hash is the one the signed index lists for that id.

## Files

| Path | What it is |
|---|---|
| `<id>.json` | One listed plugin |
| `icons/<id>.png` | Its icon, as the package has it; the entry says its hash |
| `screenshots/<id>/` | Pictures of it at work, for its page on the site; the signed index does not name them |
| `schema/entry.schema.json` | What an entry may say |
| `tools/check.mjs` | The check, also run by hand: `fp-plugin catalog check plugins/<id>.json` (the kit's command runs this file, or the copy the published kit carries) |
| `tools/catalog.mjs` | Reading a package, the comment, the index (shared with the site's build) |
| `tools/icon.mjs` | What an icon and an accent may be; the kit has a copy of the rule |
| `tools/screenshot.mjs` | What a screenshot may be |
