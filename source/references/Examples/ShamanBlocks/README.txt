SHAMAN BLOCKS — Offline HTML5 game
==================================
Launch: open ShamanBlocks/index.html (desktop double-click or within the target H5 WebView).
No server, Internet, Cocos runtime, or Vivo account is needed.

CONTROLS
- Press PLAY to start.
- Drag colored blocks horizontally within their current row.
- The pieces fall under gravity; fill all 8 cells of a row to clear it.
- Each valid drag advances the stack upward and adds a previewed new row.
- HAMMER splits pieces 3 or 4 cells long into single-cell pieces.
- MONSTER removes pieces of its indicated color.
- Collect coins by finishing rounds and buy boosters in the offline shop.
- PAUSE offers Resume / Restart / Home.

STRUCTURE
index.html             The one and only HTML entry.
manifest.json          Offline game metadata.
asset_map.json         Platform asset descriptions.
game_config.json       Editable difficulty and gameplay parameters.
js/assets.js           Local asset ID resolver data.
js/config.js           Offline version of game_config.json for file:// execution.
js/game.js             Source-derived Canvas gameplay and UI.
assets/                Local sprites and MP3 sound effects from provided project.
icon.png               512x512 game icon.
cover/poster.jpg       Portrait poster under 500KB.

IMPLEMENTATION
This is an HTML5 Canvas port of the supplied TypeScript game's mechanics.
It is NOT a Cocos Creator Web Mobile export. Vivo advertising/login/shortcut
and remote SDK dependencies were not included. Sounds are optional; browsers
may require the first user tap to enable playback.

When an H5 native bridge exists, the saving adapter attempts bridge.storage
first for synced data, with localStorage as offline fallback. Save data is small.

RIGHTS NOTICE
The provided source archive contains a disclaimer restricting its contents
to study/research and disallowing commercial usage. Obtain proper licenses
before commercial publishing. This conversion does not grant content rights.
