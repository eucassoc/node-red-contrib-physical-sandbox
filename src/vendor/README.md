# Vendored libraries

`tiles.js`, `vector-tile.js` and `bvh.js` are the same files PS.com carries in `app/vendor/` (built there by
`tools/vendor-geo.mjs` of ps-com; `tiles.js` again at commit 786a455 with three.js r187). They are bundled into `dist/pane/main.js` with the
rest of the pane; `three` inside them resolves to this package's own three.js.

- `tiles.js`: 3d-tiles-renderer 0.4.28 (Apache-2.0, NASA-AMMOS) with three.js r187's GLTFLoader and
  DRACOLoader (MIT).
- `vector-tile.js`: @mapbox/vector-tile 1.3.1 and pbf 3.2.1 (BSD-3-Clause, Mapbox).
- `bvh.js`: three-mesh-bvh 0.10.0 (MIT, Garrett Johnson), the same file as PS.com's `app/vendor/bvh.js`
  (commit c05567c): a robot's box against the buildings and street furniture of a public background.

- `usd.js` and `spark.js` (2026-12-11, commit 533b010, built there by `tools/vendor-3d.mjs`): three.js r187's
  USDLoader, USDCParser, USDComposer and GLTFLoader with fflate's inflateSync (MIT); Spark 2.4.0 (MIT, World
  Labs Technologies). A 3D background (`src/pscom/bg3d/`); loaded with it, only when one is opened.

The Draco decoder (Apache-2.0, Google) is copied by `tools/build.mjs` from three's
`examples/jsm/libs/draco/gltf` into `dist/pane/draco/`.
