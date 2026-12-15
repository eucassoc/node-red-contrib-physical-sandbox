# Where these files come from

Everything in this folder is copied from PS.com (`~/work/ps-com`, commit `615120e`) on 2026-11-11.
The owner of PS.com allowed the copy into this public repository under Apache-2.0 (2026-11-11).

Each file starts with a three-line header (source path, commit, licence note) and is otherwise
the same text as its source. Four exceptions, all marked:

- `catalog-client.js` has one seam, `setCatalogBase(base, fetchImpl?)`, so the pane can reach the
  catalog through a Node-RED route. Seam lines sit between `PSCOM-SEAM-BEGIN` / `PSCOM-SEAM-END`, or
  are a `PSCOM-SEAM-WAS <original line>` comment followed by the new line ending in `PSCOM-SEAM-NEW`.
- `fit-rect.js` is an excerpt: only `fitRect` (with its comment) from `app/src/video-rules.js`.
- `state.js` is `app/src/devices/state.js`.
- `mover-drive.js` is `app/src/devices/mover-drive.js`; its imports of `../drive-path.js` and `../record-upgrade.js` are seams to `./`.

- `bg3d/` (2026-12-11, from commit `533b010`): a 3DGS or a USD as the background. These were
  written in this package first (TypeScript, 2026-12-10 and 11), then made PS.com's own as
  JavaScript, and copied back here: `floor-points.js`, `central-box.js`, `surfaces.js`,
  `splat-heights.js`, `usd-mend.js`, `mesh-shapes.js`, `splat-collision.js`, `usd-background.js`,
  `splat-background.js`, the same names in `app/src/bg3d/`. `floor-points.d.ts` is not a copy: the
  types the hub's TypeScript reads it by. They import `../../vendor/usd.js` and `../../vendor/spark.js`
  (`src/vendor/`, PS.com's `app/vendor/`). Not copied: the hub's own `core/background-kind.ts` and
  `core/usd-refs.ts` (Node; PS.com's are written for the browser).

- `place-menu.js` (2026-12-14, from commit `28cd51f`): 「配置」 as a menu of two steps, the lists then what each holds; the pane's 配置 button opens it.
- `record-send.js` (2026-12-12): what a record sends to the stage, its position, its motion, or both; the pane's 記録 ▾ and a record played by `ps out` use it (actions.ts).
- `compare.js` (2026-12-13, from commit `ff3bbfd`): the gaps between two motions of one robot, for 「比べる」.
- `lerobot-read.js` (2026-12-13, from commit `5ba6fd9`; copied again on 2026-12-14, from commit `10c48ae`: `localDataset(files, parquet)`, a dataset in a folder of this computer read as one on Hugging Face, and `recordOf({..., source})`): a LeRobot episode read as a motion. It is handed its Parquet reader (hyparquet, which the pane bundles).
- `isaac-read.js` (2026-12-14, from commit `10c48ae`): an Isaac Lab recording (HDF5) read as a motion. It is handed a file already opened by jsfive (which the pane bundles, from npm; PS.com's is `app/vendor/jsfive.js`). Written against sample files only (`tests/fixtures/isaac-*.hdf5`, PS.com's `tests/app/fixtures/`; `isaac-sample.hdf5` as remade in commit `3e21c02`, inside the catalog Panda's joint limits), not a real Isaac Lab file: unverified.

| Here | PS.com (app/src/) |
| --- | --- |
| pose-solve.js (copied again on 2026-12-11, from commit `533b010`: a length typed for edge 2→3 is used first wherever it gives a steady lens, also where the picture could tell a depth of its own; its test with it) | the same name |
| replay-rules.js (copied again on 2026-12-15, from commit `1d3806c`: `replayPress`, what PS.com's 「再生」 does; the pane does not use it) | the same name |
| camera-model.js, floor-frame.js, roundtrip.js, i18n.js, record-upgrade.js, robot-build.js (copied again on 2026-12-09, from commit `43e0642`: the meshes are asked for at once), catalog-client.js | the same name |
| geo-frame.js (copied again on 2026-12-08, from commit `99e9a78`: drawnGate), geo-background.js (copied again on 2026-12-10, from commit `786a455`: three.js r187, the ground and the buildings take no light from the scene's environment, PCFShadowMap; before, on 2026-12-09, from `418b2b2`: its buildings and street furniture as shapes, an unseen camera over the robots) | the same name |
| orbit.js (copied again on 2026-12-15, from commit `1d3806c`: orbitFromCamera and cameraFits, a record's camera; before, on 2026-12-10, from `7397fe7`: only its opening note, the catalog's pages drive their views from it too; before, from `448d51b`, dragKind, a drag slides the ground and Shift-drag turns, on a town and on the bare floor alike; before that, from `4393291`, on a town only) | the same name |
| geo-lookup.js (copied again on 2026-12-08, from commit `25505cc`: a lookup that does not answer is given up on, PLATEAU's own search of the towns near) | the same name |
| collision.js (copied again on 2026-12-09, from commit `418b2b2`: the stop gate also asks about shapes, and says what kind stopped a robot) | the same name |
| solids.js (copied on 2026-12-09, from commit `418b2b2`: a robot's box against buildings and street furniture, three-mesh-bvh) | the same name |
| drive-defaults.js, drive-geometry.js, drive-speed.js, drive-poses.js, drive-path.js (copied on 2026-12-03, from commit `d9bf4a9`: planning a drive to a floor point) | the same name |
| mover-drive.js (copied on 2026-12-03, from commit `d9bf4a9`; its two imports point to this folder, as seams) | devices/mover-drive.js |
| gait.js, drive.js, path-band.js (copied on 2026-12-09, from commit `43e0642`: a drawn robot's legs step and its wheels roll, the hand's marks as bands of faces) | the same name |
| state.js | devices/state.js |
| fit-rect.js | excerpt of video-rules.js |
| floor-pose.js, frame-handles.js (copied on 2026-12-12, from commit `533b010`: the line-up by eye, the floor frame slid and the icons 見下ろし・傾き・高さ・回転, zoom) | the same name |
| fixed-flow.js, fixed-points.js, patch-track.js, frame-grab.js, anchor-store.js, site-registry.js (copied on 2026-12-12, from commit `533b010`: the fixed points (基準点), followed in a video or the camera; the small pictures stay in the browser's IndexedDB, the site file the hub keeps holds no pixel) | the same name |

`node tools/check-pscom-copy.mjs` compares each file with `~/work/ps-com` (when that folder exists)
and prints the differences. It is a developer tool and is not part of `npm test`.

The tests in `tests/pscom/` are PS.com's, with imports adjusted. Cases that need PS.com files outside
this set were left out: `camera-model` (floor-pose.js), `record-upgrade` (the stage test: view.js,
registry.js, drive-geometry.js, placing-rules.js), `robot-build` (the `loadRobot` cases of robot.js).
The 2026-12-12 tests (`floor-pose`, `frame-handles`, `fixed-flow`, `fixed-points`, `patch-track`, `frame-grab`,
`anchor-store`, `site-registry`) are PS.com's `tests/app/` ones; the cases that read PS.com's `messages.js` were left out
(the pane's words are in `src/pane/words.ts` and checked there). `state.test.js` uses a one-line stand-in for registry.js's `parseDevices`. `video-rules.test.js` is
not copied; its `fitRect` cases are in `fit-rect.test.js`.

`geo-background.js` imports `../vendor/tiles.js` and `../vendor/vector-tile.js`: they are in `src/vendor/`
(see its README), the same files as PS.com's `app/vendor/`.

When PS.com changes one of these files, copy it again by hand (header, seam) and update the commit.
