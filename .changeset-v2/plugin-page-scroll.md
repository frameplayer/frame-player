---
"frameplayer": patch
---

A plugin's page stays still when a permission is switched

Giving a plugin a permission or taking one back starts the plugin again, and while it did, its settings
gave way to a loading placeholder: the page jumped back to its top and flickered. The settings now stay
on screen as they were until the plugin has drawn them again.
