---
"@frameplayer/plugin": minor
---

A page of the viewer's own server opens in the browser over `http`

`app.openExternal` opens an `http` page too when it is at an address the viewer allowed the plugin (`userHosts`, `requestOrigin`): a server at home, with a code to enter on it. Any other page is still `https` alone, and still in answer to a press. A player before this one refuses it with an error, so catch it and show the address. `startPlugin` answers the same way, and now refuses an address with a user name in it, as the player does.
