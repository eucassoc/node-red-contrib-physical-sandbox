# Vendored libraries

`tiles.js` and `vector-tile.js` are the same files PS.com carries in `app/vendor/` (built there by
`tools/vendor-geo.mjs` of ps-com, commit 8f3ac76). They are bundled into `dist/pane/main.js` with the
rest of the pane; `three` inside them resolves to this package's own three.js.

- `tiles.js`: 3d-tiles-renderer 0.4.28 (Apache-2.0, NASA-AMMOS) with three.js r180's GLTFLoader and
  DRACOLoader (MIT).
- `vector-tile.js`: @mapbox/vector-tile 1.3.1 and pbf 3.2.1 (BSD-3-Clause, Mapbox).

The Draco decoder (Apache-2.0, Google) is copied by `tools/build.mjs` from three's
`examples/jsm/libs/draco/gltf` into `dist/pane/draco/`.
