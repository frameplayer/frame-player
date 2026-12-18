---
"@frameplayer/plugin": patch
---

The test helper reads an attribute without a value as the player does

In `@frameplayer/plugin/test`, pressing an `<fp-button submit>` sends its form. Before, only `submit={true}` did, and a disabled `<fp-button disabled>` could be pressed.
