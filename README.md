# node-red-contrib-physical-sandbox

Physical Sandbox for Node-RED. A pane in the editor's sidebar shows robots standing on a real site, at real
scale, over a photo or a video of that site. The robots are moved by MQTT messages (into `ps out`) or by a record
opened in the pane, what the pane does comes out of `ps in`, and what moved can be saved as a record on
[PS.com](https://physicalsandbox.com).

[日本語](README.ja.md)

Requirements: Node-RED 4.1 or later, Node.js 20 or later. Nothing in this version needs Python or
[psbx](https://pypi.org/project/physical-sandbox/), except converting your own URDF (see
[Robots only this machine has](#robots-only-this-machine-has)).

## Install

In the Node-RED user directory (`~/.node-red` by default):

```sh
cd ~/.node-red
npm i node-red-contrib-physical-sandbox
```

Restart Node-RED. The sidebar gets a tab "PS", and the palette gets a category "physical sandbox" with the
nodes `ps in`, `ps out`, `ps trial` and `ps frames` (and the config node `ps account`; `ps play (old)` is kept for one
version, see [Moving from 0.7](#moving-from-07)). The plugin never deploys flows and never does anything without a click.

After removing it in "Manage palette" and installing it again (even the same version), restart Node-RED. Up to 0.7.0,
the button of `ps play` otherwise says "Could not start or stop it".

## The pane

Open the tab "PS" in the sidebar, or press "Open in a window" to put it on
another screen. Both show the same scene and the same stream, so you can use either, or both at once.

The screens follow Node-RED's language setting (Japanese or English); messages to the agent stay in both languages.
The labels below are the English ones (the Japanese ones are in [README.ja.md](README.ja.md)).

The pane is laid out as PS.com's video screen: the picture fills it under one bar ("Background ▾", "Decide the
floor", "Place…", "Placed…", "Record ▾"). The bar holds only what the hand does on the picture (the background, the floor,
placing and moving robots), opening, playing and saving records ("Record ▾", with "On a hit" under its "Play"), and
signing in to PS.com (at the end of the bar); the agent switch is in `ps account` (below). What plays, the hits and the copies PS.com does not have
stand on the picture's top left, and messages at its foot. In a narrow sidebar the bar wraps to more rows and the
picture keeps the whole width.

**A scene for each flow tab.** The pane's scene (site, background, floor, placed robots, recording) is kept once
for each Node-RED flow tab. A `ps in`, `ps out` or `ps play` node works on the scene of the flow tab it sits on. Several
flows on one tab share that tab's scene (a node inside a subflow works on the scene of the flow tab its subflow
was put on).

- **When the tabs appear.** Once two or more flow tabs hold such a node, a row of tabs comes up
  under the bar, named as the flow tabs are. With one or none there is no row and the pane is as it was.
- **When the pane switches.** The pane shows one of the scenes at a time. It switches:
  - when you click a tab in the pane;
  - when a `ps out` is sent a record to play (or a `ps play` starts): the flow tab of that node is shown;
  - when a state message arrives at a `ps out`, but only if nothing had arrived on that flow tab for 5 seconds. A
    flow that keeps streaming does not take the view from the tab you chose.

  The flow tab open in the editor is not followed.
- **States of a tab that is not shown** still go out of the nodes as before, but the pane does not draw them and
  they are not recorded in the pane.
- **The pane's hand and the agent.** What you do in the pane (background, floor, placing, saving) and the agent's
  tools work on the scene shown. Switching stops what the pane was playing in the scene left.
- **What is kept.** Each tab's scene (site, background, floor, placed robots) and which tab was shown come back
  after Node-RED restarts (`<userDir>/physical-sandbox/scene.json` and `flow-scenes.json`). A scene made with an
  earlier version is taken over by the first flow tab that holds one of these nodes; the other tabs start
  empty. A flow tab left with neither loses its tab in the pane after a deploy; its scene is kept and comes back
  when a node is put there again.

- **Background.** Choose a photo or a video of the site. It stays in your browser and in
  `<userDir>/physical-sandbox/backgrounds/`; it is never sent to PS.com.
- **A 3DGS or a USD as the background.** "Open a 3DGS (.ply, .spz)" and "Open a USD (.usd, .usda, .usdc, .usdz)"
  in "Background ▾" take a 3D Gaussian splat (drawn by Spark) or a USD (drawn by three.js), up to 1 GB, kept as a
  photo is (this computer only, never sent to PS.com). A large `.ply` opens faster once converted to `.spz`. A USD
  must be one file: one that refers to other files (sublayers, references, payloads, textures outside a `.usdz`) is
  refused, naming them (export it flattened, or as a `.usdz`). MDL materials (OmniPBR) are shown by their colours
  and textures, with the first tile of a UDIM set only. A USD keeps its own unit and up axis. Decide its floor as on
  a photo ("Decide the floor", the 4 corners clockwise from corner 1, the 2 lengths): the corners are clicked on the
  3DGS or the USD itself; a click that meets nothing of it is not counted, and 4 corners that are not on one plane
  are refused. Edge 2→3 is measured from the corners (the length typed is not used). Where it stands is kept beside
  the file as `<name>.frame.json` (the points clicked, the matrix, the file's sha256 and size): the same file opened
  again stands where it stood, another file of the same name does not. A record saved on it carries neither the file
  nor its name (its floor, as always). A 3DGS alone is not checked for hits (a USD is: see "Things of a USD
  background"; a 3DGS with its collision mesh is, below), and there is no AR in the pane.
- **A 3DGS's collision mesh.** A 3DGS has no faces of its own. Make a collision mesh of it with PlayCanvas
  [splat-transform](https://github.com/playcanvas/splat-transform) (MIT; it needs a GPU):
  `npx @playcanvas/splat-transform room.spz --collision-mesh room.voxel.json` writes `room.collision.glb`
  beside it. With the 3DGS as the background, open it by "Open a 3DGS collision mesh (.collision.glb)" in
  "Background ▾": robots are then checked for hits in it (as "Things of a USD background") and can be put on its
  table tops (as on a USD's). It is not drawn. It is checked against the splats first (one made from another
  3DGS is refused), then kept by this computer's Node-RED by the 3DGS file itself (its sha256), so the same 3DGS
  opened again has it. The mesh is a little fatter than what is seen (the splats' spread and a voxel: 7.5 cm on
  a synthetic table with the default 5 cm voxels), so it only chooses the surface: a robot is put at the height of
  the splats there (the upper 10 % of those within 10 cm across, down to 0.2 m under the mesh's surface). Hits
  come that much early (a real capture not yet measured).
- **Placing on a table top of a USD.** On a USD background, a robot chosen in "Place" or carried (a drag, or
  "Move") is put on the level surface under the pointer, which is shown lit: the floor, a table top, a shelf board
  (faces that tilt 10° or less, joined where they meet within 2 cm). It is lit yellow when a robot being carried
  would stick out of it. A click on something that is not level places nothing and says so. The height goes into the scene
  as the robot's z (a box stands on it by half its size). A picture or a 3DGS places on the floor as before.
- **Background by address or latitude and longitude.** Enter an address, or a place as `42.65132, 143.18545`, and
  press "Show" (an address is placed by Geolonia's address data, made from the Digital Agency's Address Base
  Registry, to the house number, block or land lot number where the data has it, else by GSI's address search;
  the pane says how fine the place found is, and credits the data): the town
  round it is drawn from open data (the aerial photo of GSI, the Geospatial Information Authority of Japan, with
  the buildings, street furniture and roads of MLIT PLATEAU), in Japan. Drag to slide the ground, Shift-drag to
  turn, wheel to come closer (as on PLATEAU VIEW and Google Earth). The source is shown on the stage while it is. A record saved on it carries the
  place (`anchor`: latitude, longitude and bearing; never the address), and a record with one brings this background when it is
  opened. "Remove the background" takes it away.
- **Floor.** Click the four corners of a rectangle on the ground in the picture (1 to 4, going round), enter
  the lengths of edges 1→2 and 2→3 in metres, and press "Decide". The robots are placed on this floor
  at real scale.
- **Fixed points.** On a photo, a video or a camera, once the floor is decided the pane asks, as PS.com's video
  screen does, whether it sits on the floor in the picture: drag a floor corner (an orange square) if not. Click
  four things that do not move where they meet the floor (a column's foot, a shelf's leg) to make them fixed
  points (right-click one to add a height above it). After "Decide", while a video or the camera plays, the
  points are followed and the picture lined up again when the camera moves; points lost turn the band red until
  the floor is specified again. The small pictures round the points stay in this browser (IndexedDB) and are
  sent neither to Node-RED nor to PS.com: Node-RED keeps only where the points are (site coordinates) and how the
  picture was lined up, with the scene.
- **Line up by eye.** Under "Decide the floor", "Other ways" then "Line up by eye" lays the floor frame (or a 1 m
  grid with no floor) on the picture: drag it to slide it, drag the Look down, Tilt and Height icons up or down,
  click Turn for a quarter turn, zoom with ＋ and − (or the wheel), and press "Done".
- **Show floor.** On a photo, a video or a camera, "Show floor" in the bar shows or hides the floor frame (or the
  1 m grid with no floor) over the picture. With no background the grid is always shown.
- **Robots.** "Place…" lists the robots of three places: the PS.com catalog, the psbx cache
  (`~/.cache/physical-sandbox`) and local folders (below). Choose one, then click the floor to place it there.
  Without a connection to PS.com, only the robots on this computer are listed.
- **Lists.** Signed in to PS.com ("Sign in to PS.com" in the bar), "Place…" is your PS.com lists, each a heading over the robots and
  things in it (the lists are made on PS.com: "Add to a list" on each catalog page, and `/catalog/me`), then
  "Folders on this computer". Signed out or offline, it lists everything by where it comes from, as before lists.
- **A sign while a background loads.** An address or latitude/longitude background takes 10 to 30 seconds. Until the
  ground photos are in and the first buildings appear, a turning sign in the middle of the pane says it is loading.
- **Finding what is placed.** "Placed…" lists the robots and other things placed. Choosing one picks it as a click does (the
  orange ring at its feet) and brings the view to it. On an address or latitude/longitude background the view
  starts 60 m off and a robot is small, so the view goes to the first robot on its own when the background comes up
  or the set of robots changes.
- **Moving robots by hand**, as on PS.com's video screen. Click a robot to pick it: an orange ring lies at its feet
  and "Re-place", "Move" (for a robot that drives), "Colour…" and "Delete" come up beside it. A click away from
  the robots lets go. "Move" starts a move mode: each click on the floor sends the robot there, until Esc, the
  right button or a click on the robot again. A robot that drives (its bundle.json's `locomotion`: wheels, legs,
  a drone) is driven along PS.com's drive plan. "Colour…" offers "No colour" (all plain, no textures),
  "Product colours" (each part's colour or texture from the bundle; how a robot is placed; not offered for a
  product with neither) and eight swatches or any colour (the whole robot in one colour), kept in the record's
  `render` (`{kind: "plain"}`, none, `{colorHex}`). A robot whose bundle.json says
  nothing of how it drives is driven as a wheeled one on PS.com's default figures, and the pane says so. Drag a
  robot to carry it (it goes see-through) and let go where it goes; "Re-place" carries it until the next click.
  The left and right arrow keys turn the picked robot 15°, Delete takes it away, and Esc or the right button lets
  go (a robot being carried goes back). Nothing is moved by hand while a record plays. Only the place and the
  facing move: wheels and legs are not turned yet.
- **What the hand does goes into the flow.** A robot driven to a floor click says where it is ten times a second
  as `ps/<site>/<id>/state` (`{ "at", "type": "mover", "position", "yaw" }`), then `ps/<site>/<id>/event`
  `{ "at", "event": "arrived" }`; one put somewhere or turned by hand says one such state. These come out of every
  `ps in` node's first output, as MQTT's messages, with `msg.from = "pane"`, and are recorded. A state with a
  position from MQTT (or a play) takes the robot over: the drive by hand stops and the robot goes where MQTT says.
- **Playback.** A record is opened and played with "Record ▾" (your PS.com records, a file, a dataset, an episode
  of a trial), or by a message to `ps out` (below). The states it plays come out of `ps in`'s first output with
  `msg.from = "record"`.
- **Recording the stream.** States that arrive through `ps out` are kept as a record in the pane, as they come.
- **Saving** ("Record ▾"). "Record ▾" first says which record is open (the one "Save" writes over). "Save" makes the next version of the record you opened. "Save as a new record" makes a new
  record. Its name is free (spaces and any letters; left empty, the time and the robot's name). The name in its address
  (`handle/rec-r-…`) is made as PS.com makes it and shown once saved. Versions are never written over. "Export" writes a record file to `<userDir>/physical-sandbox/exports/`.
- **Compare** ("Record ▾"). The opened record (the one "Record ▾" names first) is A and a record file
  chosen with "Compare…" is B: the same robot is drawn twice, see-through, in two colours you can change
  from a palette. A slider moves both, and a table gives the tool-tip gap (the largest and when, the mean),
  the gap of the path's shape, the lengths, the smoothness, the grasps and each joint. A click on the
  largest gap jumps there. For a robot with two or more arms (the OpenArm) the tool-tip gap is given for each
  arm (left arm, right arm), with a line for each in the chart. "Export" saves `compare.json` and `compare.csv`. With no record opened, choose
  two. Paste a public LeRobot dataset on Hugging Face (`org/name`, `org/name#3`, or its address) into
  "Hugging Face dataset" and press once: the browser reads that one episode straight from huggingface.co
  and compares it (LeRobot v2 and v3; the SO-100/SO-101 arm, the OpenArm in three makers' layouts, the Unitree G1's
  two arms as Unitree's recorder names them, and a Panda, a UR5, a G1 or an OpenArm whose joints the dataset
  names as the catalog's robot does. A dataset of a robot with no joint table, or whose values are in other units, is refused; a gripper
  whose values are not known to be the finger's angle is left still and named). The figures are those of `psbx compare` in [psbx](https://github.com/eucassoc/physical-sandbox).
  "Folder" takes an episode of a LeRobot dataset in a folder of this computer (v2 and v3, the same robots), and
  "HDF5" a demo of an Isaac Lab recording (`data/demo_N`; for now the Franka (Panda) environments, and only a
  file with the joints' own positions, `states/articulation/robot/joint_position`; up to 512 MB). Both are read
  in the browser and sent nowhere. Isaac Lab files are checked against sample files only, not yet against a
  real recording, and the time between samples (0.05 s) is assumed. Where the pane opens records itself
  (psbx's stage), "Record ▾" opens them the same way ("Open a LeRobot folder…", "Open an Isaac Lab HDF5…"):
  only the record opened goes to the stage.

## On a hit

What happens when two robots hit is the pane's "On a hit" (under "Record ▾"), with four choices: "Do not check",
"Only tell" (the default: the robots that hit turn red and `ps in` sends the events below), "Stop the robot that
hit" and "Stop everything". It is kept in `<userDir>/physical-sandbox/collision.json`; the agent's
`ps_scene_collision` changes the same one.

- **A robot `ps out` brings in from MQTT.** On a stop it is held in the pane where it hit, and its `hit` on
  `ps in`'s second output has `"stopped": true`, so the flow can send the real robot a stop. States that come
  while it is held are recorded but not shown. It goes on from its next state that would not hit (with a
  `clear`), from a message to `ps out` whose `topic` is `release`, or from a deploy.
- **A played robot.** On a stop it stops just before the robot it would hit and stays there until the play ends,
  is stopped or starts again. "Stop everything" also pauses every play; "Go on" goes on.
- **`ps play` (old)** keeps its own setting for the robots it plays; two robots under different settings take the
  stronger (Do not check < Only tell < Stop the robot that hit < Stop everything). A `ps pane` node left in a
  flow from 0.5.2 still loads; it does nothing and warns that its settings moved, and it can be deleted.

## `ps out`: into the pane

Put `ps out` after `mqtt in` (topic `ps/#`, or narrower). It has no output. Messages on `ps/<site>/<id>/<kind>`, with `<kind>`
one of `state`, `command` or `event`, and a JSON payload with `at` in milliseconds (`at` may be left out: `ps out`
then gives the payload the time it took it), move the robots in the pane
and are recorded. The payload may be an object, JSON text or a Buffer, so any Output setting of `mqtt in`
works; anything else is ignored without an error (the node's status turns yellow). When the pane does not show
a message, the status says why: another site's than the pane's (a record opened in the pane sets the pane's site),
nothing to move, a robot a stop holds, no robot of that name in the pane, or a play under way that writes over it. The status goes
blank with the next message the pane shows. The optional Site filter passes only one site. A retained
message moves the robots but is not recorded.

**Playing a record.** A message with `msg.record` (a record, or the path of its file, as `ps trial` sends it),
`msg.ref` (a PS.com record, `handle/name` or `handle/name:version`) or `msg.trial` and `msg.episode` (an episode
of a trial run here), or the same in `msg.payload`, opens that record in the pane and plays it, as "Record ▾"
does: its flow tab is shown first, the scene stands as the record and the robots move. `msg.loop` and
`msg.speed` go with it; `msg.position: false` or `msg.motion: false` leaves that part out. The status says what
plays, or in red why it could not (a `catch` node hears it). An inject or `ps trial` can start a play this way.

A state is `{ "at": 1700000000000, "joints": { "shoulder": 0.5 }, "position": [x, y, z], "yaw": 0.2 }` with at
least one of `joints` and `position` (metres, ROS axes); `{ "joints": { "shoulder": 0.5 } }` alone is enough, as
`ps out` gives it the time it came. An `at` you give is used as spacing only: the pane shows the last state to come,
whatever its `at` (past or future), and a record keeps the spacing of each robot's `at` on the time the pane took the
first one (taken again when `at` goes back or drifts from the time it comes by more than 3 s), or for an item
`{ "at": …, "type": "item", "parent": "site", "xyz": [x, y, z] }`. Only states are kept in a record.

## `ps in`: what the pane gives out

`ps in` has no input, as `mqtt in`; wire it to `mqtt out` or a `debug` node. Its first output sends, as
`ps/<site>/<id>/<kind>` messages, what the hand does in the pane (a robot driven to a floor click, put somewhere
or turned; `msg.from = "pane"`, see above) and the states of a record the pane plays (`msg.from = "record"`;
the state of a robot a stop holds is not sent). Sent on to a broker and back through `mqtt in` and `ps out`,
they move the robots but are not recorded twice. With a Site, only that site's are sent. It sends only what
belongs to the scene of its flow tab, while that tab is shown.

The second output tells when two robots hit each other in the pane: `ps/<site>/<id>/event` with
`{ "at": 1700000000000, "event": "hit", "with": "<the other robot's id>" }`, and `"event": "clear"` when they part.
Each robot of the pair gets one message, and `at` is that of the state that made the hit. Robots touching are
not hitting; items, robots whose bundle.json gives no `dimensions`, and a robot riding another are not
checked. On "Stop the robot that hit" and "Stop everything" (the "On a hit" setting, above), a `hit` means that a played
robot stopped just before the other one: the robot that stopped gets `"stopped": true` in its payload, and the
pair's `clear` comes when the stop is released (the play ends, is stopped or starts again), not when the robots
part. A `clear` made by a release carries the time of the release as `at`. With a Site, only that site's events are sent. Every `ps in` sends them, so two `ps in` nodes send each
event twice. These events are not recorded.

Every event says what was hit in `"kind"`: `"robot"` for another robot.

**Buildings and street furniture**: while the pane shows a background found by an address or a latitude and
longitude (PLATEAU's buildings and street furniture), the second output also tells when a robot hits a building
or a pole, a sign and the like: `{ "at": …, "event": "hit", "with": "building", "kind": "building" }` (street
furniture is `"furniture"`), one message for the robot alone, and `"event": "clear"` when it is out again. The
robot's box is checked from 0.15 m above the floor, so the ground and kerbs are not hits; a robot put down inside a
building is not hitting it until it goes through a wall. Only the pane has the buildings' shapes, so **buildings are
only checked while a pane is open, shows the background and looks at that flow's tab** (robots hitting each other
are checked without a pane, as before). Several panes tell a hit once. On "Stop the robot that hit" and "Stop
everything" the pane draws the robot stopped before the building and the hub holds its later states, **but one or two
messages (0.1–0.2 s at ten a second) may leave `ps in`'s output before the hub hears of the hit from the pane**:
allow for that when the messages stop a real machine. The pane sends the hub the robot's name, the kind and the
time only: nothing of the map or the picture.

**Things of a USD background**: while the pane shows a USD background, a robot that hits a thing in it (a shelf, a
box, a pillar: any of its meshes as drawn) is told the same way, with `"with": "object", "kind": "object"`, and the
"On a hit" settings stop it as they stop one at a building. As for buildings, the box is checked from 0.15 m above
the floor (the USD's floor is no hit), only while a pane shows it, and the same one or two messages may leave
`ps in` first. It is checked before the floor is decided too; a USD whose floor is not at the site's floor then
makes every robot hit it: decide the floor. A 3DGS background is not checked (it has no faces).

## `ps play` (old): from a record out to MQTT

**Deprecated in 0.8.0; it goes in the next version.** Use "Record ▾" or `ps out` to play a record, and `ps in`
for its states. Until then a flow with `ps play` loads and works as below, and each deploy warns once.

`ps play` plays a record's motion in time as `ps/<site>/<id>/state` messages, on its output and in the pane.
The record is either this node's own (JSON pasted in, or "From a file" to read a record file of this computer)
or a PS.com record (`handle/name` or `handle/name:version`); a message may hand one in as `msg.record` (the record
itself or the path of its file), which is then played in place of the node's own. Its field suggests records as you type, as
Node-RED's own suggestions do: from the first character, a moment after the last key, at most 10 from PS.com's
catalog with the typed part in bold (name, handle/name and date); ↑ ↓ choose, Enter or a click takes one, Esc
closes. Focused while empty, it suggests your own records (signed in) and the ones chosen lately in this
Node-RED. The last row, "Search the PS.com catalog…", opens the catalog's records page in the browser. A
handle/name typed as it is needs no suggestion. What you type is sent to PS.com only, to search the records). Its settings also hold the speed, looping, the PS.com account (below) and
"Send to the pane", two boxes, "Position" and "Motion" (both on for a new node): what of the record goes to the
pane at each play.

- **Position and Motion**: playing replaces the robots in that flow tab's scene with the record's robots, and
  they move as recorded. The robots that were placed there are gone, and the site becomes the record's. A record
  with a place (a public background) or a floor brings them too; one without leaves out the background and floor
  an earlier record brought and keeps the ones you chose.
- **Motion alone**: nothing is replaced. The robots that stand in the scene keep their places (an arm put on a
  table top stays on it) and move as the record's robots did. A robot of the record moves one of the same product:
  the one of the same name first, else in the order they were put. A motion that drives (positions) sets out from
  where that robot was put, facing as it was put. The motion of a record's robot with none to move goes out of
  the node as recorded, so a flow with nothing in the pane still plays into `mqtt out`. The states play on the
  scene's site as it is.
- **Position alone**: the scene is replaced with the record's and nothing moves in the pane; the record's motion
  still goes out of the node.
- **Neither**: nothing goes to the pane; the record's motion still goes out of the node.

A node from 0.7.0 or before had one box, "Open in the pane": on reads as Position and Motion, off as Motion alone
(a robot that drives used to jump to the record's place then; it now sets out from where it stands).

Either way, playing shows that flow tab in the pane. Only that tab's scene is replaced: the scenes of the other
flow tabs stay as they are.

The node's button in the editor
(once deployed) sends it `start`, or `stop` while it plays.
Send it `start`, `stop` or `rewind` as the payload, or `{"command": "start", "speed": 2, "loop": true}`.
Wire its output to `mqtt out` to publish; retain is `mqtt out`'s setting.

To start music or a video together with it, wire the same inject to the music node as well: both start on the
same message.

What `ps play` plays is not recorded in the pane, and neither are its messages when they come back through a
broker and `ps out`; they still move the robots.

On the pane's "Stop the robot that hit", the states of a robot that stopped are not sent on the output either,
so a robot listening through `mqtt out` stops where the pane's does. On "Stop everything", the node pauses with
every play and goes on with its button, a `resume` message, "Go on" in the `ps account` settings, or the agent's `ps_stream_resume`. Each start, stop, rewind, loop round and end of the node frees
the robots that were stopped, and so does a deploy.

## `ps trial`: trials of a simulated field

`ps trial` runs a trial on this computer: a simulated field (MuJoCo) is run episode after episode from starts
that differ, and each episode goes into the flow as it ends. The physics is psbx's
([physical-sandbox](https://github.com/eucassoc/physical-sandbox), Python): the node starts
`psbx sim trial run` as a child process and reads what it prints, so psbx has to be installed here
(`pip install 'physical-sandbox[sim]'`; its command can be given in the node when it is not on the PATH).

- `msg.payload` `start` begins a trial, `stop` ends it. An object (`{"command": "start", "episodes": 5, "seed": 9,
  "vary": {...}}`) gives this start's own numbers.
- Output 1, once per episode: `msg.payload` is the episode's line (`episode`, `seed`, `start`, `result`
  `success` / `fail` / `unknown`, `reason`, `durationS`, `events`), `msg.record` the path of its record.
- Output 2, at the end: the counts and the folder.
- **An episode you choose goes to the pane through `ps out`**: wire output 1 into a `ps out` (through a `switch`
  on `payload.result` for the failed ones only). `ps out` opens `msg.record` in the pane and plays it. The
  episodes are also listed under "Record ▾" in the pane.

Its settings: the field (`cell`, the OpenArm cell), what moves the machine (`pose`: fixed poses, no policy; or a
LeRobot policy, with psbx's `[lerobot]` extra), how many episodes, the seed, how the starts vary
(`{"box-1": {"dx": {"uniform": [-0.03, 0.03]}, "dy": [0, 0.02]}}`: metres and degrees from the item's home; a
number is fixed, a list goes in turn, `uniform` is drawn for every episode), a task rules file that decides each
episode's result (without one the field's own events do), and the output folder
(`<userDir>/physical-sandbox/trials` by default; each start writes a new folder there).

What comes out is what happened on this field from these starts; it says nothing about a real machine. The
records and results stay in that folder on this computer. `examples/trial-to-pane.json` is a flow to import:
a trial of five episodes whose successful episodes play in the pane (one of them starts out of reach and fails;
an episode the arm could not even begin, `unreachable`, has no motion to play). The `ps trial` node's psbx command
has to be the psbx that has `sim`: give its full path (for example `<your venv>/bin/psbx`) when another `psbx` comes
first on the PATH.

## `ps frames`: the pane's picture into the flow

`ps frames` sends the pane's picture (the background with the robots drawn over it) into the flow as JPEG
pictures: `msg.payload` is a Buffer (image/jpeg), `msg.topic` is `ps/<site>/frame`, with `msg.width`,
`msg.height` (pixels) and `msg.at` (ms). It is PS.com's "serve this picture" turned into messages. While one is
deployed, the pane's bar shows "Send this picture to the flow"; nothing is sent until you press it, it is red while
pictures go, and pressing it again stops them. Pictures are sent only while the pane is shown. Its settings are how
many a second (2 by default, at most 15; pictures that come sooner are dropped) and the longest side (960 px by
default). With a camera as the background the pictures carry the camera's picture. They go only to this Node-RED's
flows (to the computer Node-RED runs on, when the browser is on another one), never to PS.com.

## Robots only this machine has

Your own robot (a URDF) can be shown without sending it anywhere. Convert it with psbx from the main branch
(the next release; 0.1.2 on PyPI does not have it yet):

```sh
psbx machine bundle path/to/robot.urdf --out ~/robots/myarm --name myarm
```

and tell Node-RED the folder in `settings.js`:

```js
physicalSandbox: {
  localMachineDirs: ['~/robots'],            // folders holding <name>/bundle.json
  catalogBase: 'https://physicalsandbox.com', // optional; $PS_CATALOG_URL wins
  site: 'local',                              // optional; the site in ps/<site>/<id>/<kind>
},
```

Each robot goes in its own folder under the configured folder (`--out` is the folder `bundle.json` is written into). `~` is your home folder, and other relative paths are taken from the user directory. A record that uses such a
robot cannot be saved to PS.com (PS.com does not have the robot); it stays on this computer as "Not on PS.com".

## PS.com: sign-in and saving

Press "Sign in to PS.com" at the end of the pane's bar: it shows a code, to enter on PS.com as the pane says.
There is one sign-in per Node-RED, kept in `<userDir>/physical-sandbox/ps-com-token.json`; the pane's saves, your
PS.com records and the agent all use it. Signed out, the pane's "Record ▾" only says that saves are kept on this
computer.

The `ps account` config node no longer signs in (its settings say where to). It holds the agent switch "Share the
pane's frames with the agent" (below), and shows what the agent plays now with "Stop", and "Go on" after a hit
paused the plays (both act at once).

If a save cannot reach PS.com (offline, signed out, PS.com failing), the record is kept in
`<userDir>/physical-sandbox/unsent/` and the pane shows "Not on PS.com" with a button "Send again". It survives a restart of Node-RED. If the record you saved over was changed elsewhere meanwhile, your
copy is saved as a new record and the pane says so. A copy that can never go (it uses a robot only this
computer has, or belongs to another account) can be taken away with "Remove" on its line.

## Moving from 0.7

0.8.0 names the nodes as Node-RED's MQTT nodes: `ps in` is where the pane's messages come into a flow, `ps out`
is where a flow sends into the pane.

- **`ps in` of 0.7 with wires into it**: replace it with `ps out` (same Site). Until you do, it shows a red
  status, warns once at deploy, and still passes what comes in to the pane. Its output is now what the pane
  gives out, not the messages it was given.
- **"On a hit" of `ps in`** is gone: the pane's "On a hit" is the one setting.
- **`ps play`** still works for this version and warns once at deploy: play records with "Record ▾", or send
  `msg.record`, `msg.ref` or `msg.trial` and `msg.episode` to `ps out` (an inject or `ps trial` before it).
- **Signing in** moved from `ps account` to the pane's "Sign in to PS.com".

## Claude Desktop

`ps-nodered-mcp` lets Claude Desktop (or any MCP client that starts a command) use the agent tools of the Node-RED running on this computer.

### Connecting Claude Desktop

Add this to Claude Desktop's configuration (`claude_desktop_config.json`) and restart it:

```json
{"mcpServers": {"node-red-physical-sandbox": {"command": "npx", "args": ["-y", "-p", "node-red-contrib-physical-sandbox", "ps-nodered-mcp"]}}}
```

(If the package is installed, `"command"` can be the path of the `ps-nodered-mcp` bin instead.) Node-RED must be running with this package installed, and the Node-RED editor open in a browser tab for the tools that need it (flows, pane pictures).

Options (add them to `args` after `ps-nodered-mcp`):

- `--url <address>`: the MCP route of Node-RED. Default `http://127.0.0.1:1880/physical-sandbox/mcp`; also `PS_NODERED_URL`. When Node-RED's settings set `httpAdminRoot`, the address must include it (for example `http://127.0.0.1:1880/admin/physical-sandbox/mcp` for `httpAdminRoot: '/admin'`).
- `--user-dir <folder>`: Node-RED's user folder (userDir). Default `~/.node-red`; also `NODE_RED_USER_DIR`. If you start Node-RED with `-u <folder>`, give the same folder here.
- `PS_BRIDGE_POLL_MS` (environment): while Node-RED cannot be reached, how often the bridge looks again for its tools, in milliseconds. Default 5000.

The key lives in `<userDir>/physical-sandbox/mcp-key`. The plugin creates it when Node-RED starts (readable by your user only; on Windows this file mode has no effect, so the folder's own permissions are what protect it), and the bridge reads it from there. The route answers only this computer, and only with that key.

Limits of "this computer only":

- Behind a reverse proxy or a tunnel on the same computer (nginx, Cloudflare Tunnel, ngrok and so on), every caller looks local to Node-RED, and only the key guards the route. Keep the key file private.
- Node-RED in Docker does not see the host's calls as loopback, so the MCP route refuses them: the bridge does not work with Node-RED in a container.

### What the agent can do

- **Look at the setup.** The status of the pane (sign-in, scene, editors and panes open, the pictures switch) and the robots available, with their joints and chains.
- **Work out poses.** Inverse kinematics for a chain of a robot (position only in this version): the joint angles that put a hand at a point, or the closest ones when it is out of reach.
- **Set the scene and play motion.** Place or remove robots, play state messages in the pane (a new attempt replaces the last one; loops can be stopped), and turn messages into a record for a `ps play` node.
- **Choose a public background.** Show the town round an address or a latitude and longitude in Japan, as the pane's "Background by address or latitude and longitude" does (`ps_scene_background`), or take it away. An address the agent gives is searched by GSI's address search from Node-RED (see below).
- **Check collisions.** Ask when robots of the record overlap (`ps_collisions`, checked every 0.1 s on the record's own motion, at a wider step for a very long record; the answer gives the step), choose what to do on a hit (`ps_scene_collision`: off, notify, stopRobot or stopAll) and go on after a stopAll pause (`ps_stream_resume`).
- **Open and save records.** Open a PS.com record, and save the stream as a new record or as the next version of the open one (same rules as the pane).
- **Work on flows.** Read the flows in the open editor and propose a flow (see "No deploying" below). Reading the flows (`ps_flows_read`) sends them to the agent, and through it to its AI provider: function nodes' code, broker addresses and the values of environment variables that are not secret (credentials are never included).
- **Look at the pane.** Only while the switch below is on.

### The pictures switch

The switch "Share the pane's frames with the agent" in the settings of a `ps account` node is **off by default**: without a `ps account` node, or with the switch off and deployed, it is off. While it is **on** and deployed, the agent can ask for pictures of the pane (`ps_pane_frames`), and those pictures include the background photo or video. They go to the agent, and through it to the AI provider the agent runs on. This is the one place where pictures leave your machine. They are never sent to PS.com. With the switch off, nothing is sent and the tool is refused.

### No deploying

The agent never deploys. `ps_flow_propose` makes the Node-RED editor import the nodes (in a new tab, with new ids, so nothing of yours is overwritten) as an undeployed change, and shows a notice. Nothing runs until you check it and press Deploy: your Deploy is the approval.

### Example

You ask Claude: 「OpenArm に盆踊りさせて」 (make OpenArm dance a bon odori). The agent places OpenArm, works out arm poses with the inverse kinematics tool (both hands above the head, and so on), and plays them in a loop. You see the robot dancing in the pane. Then it may offer a flow: it proposes `inject → ps play → mqtt out` in a new tab of the editor, waiting for your Deploy. Music is not part of this: sync it with another node. The background (the real site behind the robot) is chosen by you in the pane.

## Privacy and limits

- The background photo or video never leaves this computer, except while you turn on the `ps account` node's "Share the pane's frames with the agent" switch: then the pictures go to the connected agent and its AI provider (never to PS.com); and while you press the pane's "Send this picture to the flow" (a `ps frames` node deployed): then they go to this Node-RED's flows. Only the record (states and the scene's devices)
  goes to PS.com, and only when you save.
- When Node-RED's `adminAuth` is on, the textures of robots are not loaded (the shapes are).
- An address typed in the pane is looked up by this browser in Geolonia's address data
  (`japanese-addresses-v2.geoloniamaps.com`, CC BY 4.0, made from the Digital Agency's Address Base Registry; land lot
  places also come from the registry office maps of the Ministry of Justice). Geolonia sees the prefecture, the
  municipality and which town (the files and byte ranges asked for), never the numbers. Geolonia offers this data
  free for now and may stop or change it; hosting the data ourselves is planned for later. When it finds no block, house or land lot, the address as typed also goes
  to GSI's address search.
- A background by address or latitude and longitude is fetched by this browser straight from GSI and PLATEAU (never
  through Node-RED or PS.com): they see which place is looked at. GSI says its
  address search is meant mainly for its own map and may change or stop without notice. PLATEAU's delivery is a trial without a promise of
  service; when it cannot be reached only the aerial photo is shown. Which municipality the place is in is asked
  of GSI; when it has not answered in 4 seconds PLATEAU is asked which municipalities are near, and all of them are
  shown (near a border the neighbour's buildings are shown too). A lookup is given up on after 10 seconds. Where a
  place's data was found is kept in this browser (localStorage) and used when the lookups do not answer.
- When an agent chooses the background by an address (`ps_scene_background`), Node-RED sends the address to GSI's
  address search (the pane's own search goes from the browser). A latitude and longitude is not searched. The
  drawing is still fetched by the browser.

## Development

```sh
npm install
npm run build
npm test            # against Node-RED 4.1.x
npm run test:nr5    # the smoke test against Node-RED 5.0.x
npm run start:dev   # Node-RED on http://127.0.0.1:1881 with this package installed
```

`npm run start:dev -- <userDir>` uses that user directory instead of a new temporary one.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
