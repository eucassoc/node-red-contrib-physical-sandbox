// Copied from app/src/geo-background.js of ps-com (commit 786a455).
// Copied 2026-12-10, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * A public background under a record: the place at a latitude and longitude, drawn from open
 * data, in the record's own frame (+Y up, a metre a metre, the anchor on the origin).
 *
 *   - the ground: GSI's seamless aerial photo (25 tiles at zoom 18, about 560 m across), with the
 *     roads of PLATEAU's road model painted over it with sharp edges (carriageway, footway,
 *     island: the polygons of the road ledger), coarsely on the whole and finely near the anchor;
 *   - the buildings and the street furniture (poles, signs): PLATEAU's 3D tiles. A building that
 *     comes as a plain box gets its roof from the photo under it and a quiet wall colour;
 *   - a sky, a sun and its shadows.
 *
 * Everything is fetched by the browser from the two providers as it is needed; nothing passes
 * through our server. What is fetched says where the person is looking: that is in the nature of
 * a map, and is said in the terms. PLATEAU's delivery is a trial without a promise (geo-lookup.js),
 * so whatever fails is left out and the rest is drawn.
 *
 * The heights of PLATEAU's tiles are above the ellipsoid; the photo is flat. The ground is put
 * on the feet of the buildings near the anchor, so neither a geoid model nor the terrain is needed
 * to stand a machine on the road. The ground is flat: slopes are not drawn (a limit, said in the
 * design: docs/superpowers/specs/2026-11-26-geo-background-design.md in robo).
 *
 * The buildings and the street furniture are also shapes a robot's box can hit (solids.js;
 * `solidOf`): every mesh of their tiles, as fine as it is loaded. A camera that draws nothing
 * (`watch`) keeps the tiles round the robots loaded whatever the screen's camera looks at.
 * While the background has stepped aside (AR) there are no shapes: the real place is not this town.
 *
 * The first trial of this was examples/sarabetsu-platoon/geo-trial in robo (2026-11-26).
 */

import * as THREE from 'three';
import { TilesRenderer, GLTFExtensionsPlugin, DRACOLoader } from '../vendor/tiles.js';
import { VectorTile, Pbf } from '../vendor/vector-tile.js';
import { drawnGate, frameFromEcef, tileOf, tileSizeM } from './geo-frame.js';
import { lookupBackground, GSI_PHOTO, GSI_PHOTO_MAX_ZOOM, LOOKUP_WAIT_MS } from './geo-lookup.js';
import { createSolids, watchOver, WATCH_FOV_DEG } from './solids.js';

const GRID = 5;                 // photo tiles a side
const FAR_PX = 4096;            // the whole ground's canvas
const NEAR_M = 280;             // the finely painted patch round the anchor [m]
const NEAR_PX = 4096;
const ROAD_ZOOM = 16;           // PLATEAU's road tiles go no deeper
const SKY = 0xdfe7ea;
const ROAD = Object.freeze({ car: '#55585b', walk: '#b3afa6', isle: '#93a184', other: '#5f6164' });
const SUN = new THREE.Vector3(-70, 75, 55);   // from the south-west of a frame whose +X is east

/** Which kind of road surface a `tran:function` of PLATEAU's road model is. */
export function roadKind(fn) {
  const text = String(fn ?? '');
  return text.includes('歩道') ? 'walk' : text.includes('島') ? 'isle' : text.includes('車道') ? 'car' : 'other';
}

/** `{z}/{x}/{y}` filled in. */
export const tileUrl = (template, z, x, y) => template.replace('{z}', z).replace('{x}', x).replace('{y}', y);

/**
 * The material, taking no light from `scene.environment` (the stage's room light for the machines).
 * three r187 lights MeshLambertMaterial with the scene's environment too (r180 did not) and sets
 * its `envMapIntensity` from `scene.environmentIntensity`, so that cannot be turned down on the
 * material: the image-based light is taken out of its shader instead. Without it the ground and
 * the buildings look as they did under r180 (held back for three lights and no tone mapping).
 * Call it after the material's own `onBeforeCompile` is set: that is kept and run first.
 */
export function withoutEnvironmentLight(material) {
  // The material's own shader changes (the buildings' roofs) run first; give it them before this
  const own = material.onBeforeCompile;
  const key = `${own.toString()}|without-environment-light`;
  material.onBeforeCompile = (shader, renderer) => {
    own.call(material, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_maps>', '');
  };
  material.customProgramCacheKey = () => key;
  return material;
}

/**
 * @param {object} options
 * @param {THREE.WebGLRenderer} options.renderer
 * @param {THREE.Camera} options.camera
 * @param {THREE.Scene} options.scene      the background, the sky and the fog are put on it and taken off again
 * @param {{lat:number, lon:number, bearingDeg:number}} options.anchor
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => THREE.Object3D[]} [options.casters]  what should throw a shadow on the ground (the machines)
 * @param {string} [options.dracoPath]     where the Draco decoder's files are
 * @returns {{ group, ready: Promise<object>, drawn: Promise<void>, update(): void, dispose(): void, groundY: number|null }}
 *   `ready`: the place was looked up (what was found). `drawn`: enough is drawn to stop saying it is loading
 */
export function createGeoBackground({ renderer, camera, scene, anchor, fetchImpl = globalThis.fetch.bind(globalThis), casters = () => [], dracoPath = new URL('../vendor/draco/', import.meta.url).href }) {
  let disposed = false;
  // When enough is drawn to stop saying it is loading (geo-frame.js's drawnGate; 2026-12-08)
  const gate = drawnGate(GRID * GRID);
  const group = new THREE.Group();
  group.name = 'geo-background';
  // Inside `enu` x is east and z is south, whatever the record's bearing
  const enu = new THREE.Group();
  enu.rotation.y = ((anchor.bearingDeg ?? 0) - 90) * Math.PI / 180;
  group.add(enu);
  const world = new THREE.Group();   // PLATEAU's things; lowered so their feet are on y = 0
  enu.add(world);

  const own = tileOf(anchor.lat, anchor.lon, GSI_PHOTO_MAX_ZOOM);
  const TILE_M = tileSizeM(anchor.lat, GSI_PHOTO_MAX_ZOOM);
  const X0 = Math.floor(own.x) - 2, Y0 = Math.floor(own.y) - 2, SIZE = GRID * TILE_M;
  const WEST = (X0 - own.x) * TILE_M, NORTH_Z = (Y0 - own.y) * TILE_M;

  // ---- what was there before, to give back --------------------------------
  const before = {
    background: scene.background, fog: scene.fog,
    shadows: renderer.shadowMap.enabled, shadowType: renderer.shadowMap.type,
  };
  let sky;
  {
    const c = document.createElement('canvas'); c.width = 4; c.height = 256;
    const g = c.getContext('2d'), k = g.createLinearGradient(0, 0, 0, 256);
    k.addColorStop(0, '#5f93c9'); k.addColorStop(0.5, '#b9d2e6'); k.addColorStop(0.62, '#dfe7ea'); k.addColorStop(1, '#dfe7ea');
    g.fillStyle = k; g.fillRect(0, 0, 4, 256);
    sky = new THREE.CanvasTexture(c); sky.colorSpace = THREE.SRGBColorSpace;
  }
  const fog = new THREE.Fog(SKY, 250, 1400);
  let shown = false;
  /**
   * Draw the background or step aside (AR: the real place is the background there, and a sky or
   * a town drawn over the camera's picture would hide it). Stepping aside gives the scene back
   * its own background, fog and shadow setting.
   */
  function show(on) {
    if (disposed || on === shown) return;
    shown = on;
    group.visible = on;
    scene.background = on ? sky : before.background;
    scene.fog = on ? fog : before.fog;
    renderer.shadowMap.enabled = on ? true : before.shadows;
    // PCFShadowMap is soft since three r182 (PCFSoftShadowMap is gone in r187 and falls back to it)
    renderer.shadowMap.type = on ? THREE.PCFShadowMap : before.shadowType;
    renderer.shadowMap.needsUpdate = true;
  }
  show(true);

  const sun = new THREE.DirectionalLight(0xfff2dc, 1.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05;
  Object.assign(sun.shadow.camera, { left: -90, right: 90, top: 90, bottom: -90, near: 1, far: 320 });
  sun.position.copy(SUN);
  enu.add(sun, sun.target);

  // ---- the ground ----------------------------------------------------------
  const photo = document.createElement('canvas');
  photo.width = photo.height = 256 * GRID;
  const pctx = photo.getContext('2d');
  pctx.fillStyle = '#7b8672'; pctx.fillRect(0, 0, photo.width, photo.height);
  const photoTex = new THREE.CanvasTexture(photo);
  photoTex.colorSpace = THREE.SRGBColorSpace;
  const far = document.createElement('canvas'); far.width = far.height = FAR_PX;
  const near = document.createElement('canvas'); near.width = near.height = NEAR_PX;
  const farTex = new THREE.CanvasTexture(far), nearTex = new THREE.CanvasTexture(near);
  for (const t of [farTex, nearTex]) { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); }
  const grain = document.createElement('canvas'); grain.width = grain.height = 128;
  {
    const g = grain.getContext('2d'), d = g.createImageData(128, 128);
    for (let i = 0; i < d.data.length; i += 4) { const v = 90 + Math.random() * 110; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255; }
    g.putImageData(d, 0, 0);
  }

  let roads = [];   // { kind, rings: [[ [east, south], ... ]] } in metres from the anchor
  function paintRoads(ctx, x0, z0, pxPerM) {
    if (!roads.length) return;
    const path = (r) => {
      const p = new Path2D();
      for (const ring of r.rings) { ring.forEach(([x, z], i) => (i ? p.lineTo((x - x0) * pxPerM, (z - z0) * pxPerM) : p.moveTo((x - x0) * pxPerM, (z - z0) * pxPerM))); p.closePath(); }
      return p;
    };
    for (const kind of ['other', 'car', 'isle', 'walk']) {
      for (const r of roads) {
        if (r.kind !== kind) continue;
        const p = path(r);
        ctx.globalAlpha = 0.82; ctx.fillStyle = ROAD[kind]; ctx.fill(p, 'evenodd');
        if (kind === 'walk' || kind === 'isle') { ctx.globalAlpha = 0.9; ctx.strokeStyle = '#e4e0d6'; ctx.lineWidth = Math.max(1, 0.14 * pxPerM); ctx.stroke(p); }
      }
    }
    ctx.globalAlpha = 0.10; ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = ctx.createPattern(grain, 'repeat'); ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  }
  let painting = false;
  function paintGround() {
    // many tiles arrive close together: one painting a frame is enough
    if (painting || disposed) return;
    painting = true;
    requestAnimationFrame(() => {
      painting = false;
      if (disposed) return;
      const f = far.getContext('2d');
      f.imageSmoothingQuality = 'high';
      f.drawImage(photo, 0, 0, FAR_PX, FAR_PX);
      paintRoads(f, WEST, NORTH_Z, FAR_PX / SIZE);
      const n = near.getContext('2d');
      n.imageSmoothingQuality = 'high';
      const k = photo.width / SIZE;
      n.drawImage(photo, (-NEAR_M / 2 - WEST) * k, (-NEAR_M / 2 - NORTH_Z) * k, NEAR_M * k, NEAR_M * k, 0, 0, NEAR_PX, NEAR_PX);
      paintRoads(n, -NEAR_M / 2, -NEAR_M / 2, NEAR_PX / NEAR_M);
      farTex.needsUpdate = true; nearTex.needsUpdate = true; photoTex.needsUpdate = true;
    });
  }
  // Without tone mapping the three lights of the stage would wash the photo out: it is held back
  const groundTint = new THREE.Color(0.62, 0.62, 0.62);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(SIZE, SIZE), withoutEnvironmentLight(new THREE.MeshLambertMaterial({ map: farTex, color: groundTint })));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(WEST + SIZE / 2, -0.02, NORTH_Z + SIZE / 2);
  ground.receiveShadow = true;
  const patch = new THREE.Mesh(new THREE.PlaneGeometry(NEAR_M, NEAR_M), withoutEnvironmentLight(new THREE.MeshLambertMaterial({ map: nearTex, color: groundTint, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })));
  patch.rotation.x = -Math.PI / 2;
  patch.position.set(0, -0.01, 0);
  patch.receiveShadow = true;
  enu.add(ground, patch);

  function loadPhoto(template) {
    for (let i = 0; i < GRID; i += 1) for (let j = 0; j < GRID; j += 1) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      img.onload = () => { if (!disposed) { pctx.drawImage(img, i * 256, j * 256); paintGround(); } gate.photo(); };
      img.onerror = () => gate.photo();
      img.src = tileUrl(template, GSI_PHOTO_MAX_ZOOM, X0 + i, Y0 + j);
    }
  }

  async function loadRoads(template) {
    const scale = 2 ** (GSI_PHOTO_MAX_ZOOM - ROAD_ZOOM);
    const tx = Math.floor(own.x / scale), ty = Math.floor(own.y / scale), seen = new Set(), got = [];
    await Promise.all([-1, 0, 1].flatMap((dx) => [-1, 0, 1].map(async (dy) => {
      const answer = await fetchImpl(tileUrl(template, ROAD_ZOOM, tx + dx, ty + dy)).catch(() => null);
      if (!answer || !answer.ok) return;
      const vt = new VectorTile(new Pbf(await answer.arrayBuffer()));
      for (const layer of Object.values(vt.layers)) for (let i = 0; i < layer.length; i += 1) {
        const f = layer.feature(i);
        const key = `${f.properties.gml_id}:${dx}:${dy}`;
        if (f.type !== 3 || seen.has(key)) continue;
        seen.add(key);
        got.push({
          kind: roadKind(f.properties.tran_function),
          rings: f.loadGeometry().map((ring) => ring.map((p) => [
            ((tx + dx + p.x / layer.extent) * scale - own.x) * TILE_M,
            ((ty + dy + p.y / layer.extent) * scale - own.y) * TILE_M,
          ])),
        });
      }
    })));
    if (disposed) return;
    roads = roads.concat(got);   // several towns near a border each bring their own
    paintGround();
  }

  // ---- the buildings -------------------------------------------------------
  const roof = { map: { value: photoTex }, origin: { value: new THREE.Vector2(WEST, NORTH_Z) }, size: { value: SIZE }, toEnu: { value: new THREE.Matrix4() } };
  const wall = new THREE.MeshLambertMaterial({ color: 0xb9b4aa });
  wall.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { roofMap: roof.map, roofOrigin: roof.origin, roofSize: roof.size, toEnu: roof.toEnu });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vEnu;\nattribute float _batchid;\nvarying float vId;\nuniform mat4 toEnu;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvEnu = (toEnu * modelMatrix * vec4(transformed, 1.0)).xyz;\nvId = _batchid;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vEnu;\nvarying float vId;\nuniform sampler2D roofMap;\nuniform vec2 roofOrigin;\nuniform float roofSize;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec3 fn = normalize(cross(dFdx(vEnu), dFdy(vEnu)));
        vec2 ruv = vec2(vEnu.x - roofOrigin.x, roofOrigin.y + roofSize - vEnu.z) / roofSize;
        float tint = 0.86 + 0.14 * fract(sin(vId * 12.9898) * 43758.5453);
        if (abs(fn.y) > 0.5 && ruv.x > 0.0 && ruv.x < 1.0 && ruv.y > 0.0 && ruv.y < 1.0) diffuseColor.rgb = texture2D(roofMap, ruv).rgb * 0.7;
        else diffuseColor.rgb *= tint * (0.9 + 0.1 * smoothstep(0.0, 6.0, vEnu.y));`);
  };
  withoutEnvironmentLight(wall);
  function dress(mesh) {
    const geometry = mesh.geometry;
    if (!geometry.attributes._batchid) geometry.setAttribute('_batchid', new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count), 1));
    mesh.material = wall;
  }

  // A textured tile under the stage's lights (three of them, an environment, no tone mapping)
  // burns out to white: its own colours are held back and it is made matt
  const calmed = new WeakSet();
  function calm(material) {
    for (const m of Array.isArray(material) ? material : [material]) {
      if (!m || calmed.has(m)) continue;
      calmed.add(m);
      m.color?.multiplyScalar(0.5);
      if ('metalness' in m) m.metalness = 0;
      if ('roughness' in m) m.roughness = 1;
      if ('envMapIntensity' in m) m.envMapIntensity = 0;
    }
  }

  // ---- the shapes a robot can hit (solids.js) --------------------------------
  const solids = createSolids();
  const SOLID_KIND = { buildings: 'building', furniture: 'furniture' };
  /** mesh.uuid → mesh, for the shapes handed to `solids`: their places are kept in step (update) */
  const solidMeshes = new Map();
  // The unseen camera over the robots (watch): given to every tile set, never drawn with
  const WATCH_PX = 1024;
  const watcher = new THREE.PerspectiveCamera(WATCH_FOV_DEG, 1, 1, 4000);
  watcher.up.set(0, 0, -1);
  let watching = false;
  function giveWatcher(tiles) {
    tiles.setCamera(watcher);
    tiles.setResolution(watcher, WATCH_PX, WATCH_PX);
  }

  const draco = new DRACOLoader().setDecoderPath(dracoPath);
  const tilesets = [];
  function addTiles(name, url) {
    const tiles = new TilesRenderer(url);
    tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco, rtc: true, autoDispose: false }));
    tiles.errorTarget = 6;
    tiles.setCamera(camera);
    tiles.setResolutionFromRenderer(camera, renderer);
    tiles.group.matrixAutoUpdate = false;
    tiles.group.matrix.fromArray(frameFromEcef({ lat: anchor.lat, lon: anchor.lon, bearingDeg: 90 }, heightGuess));
    tiles.group.matrixWorldNeedsUpdate = true;
    if (name === 'buildings') tiles.addEventListener('load-model', () => gate.model());
    tiles.addEventListener('load-model', ({ scene: model }) => model.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true;
      if (name === 'buildings' && !o.material.map) dress(o);
      else calm(o.material);
    }));
    if (SOLID_KIND[name]) {
      tiles.addEventListener('load-model', ({ scene: model }) => model.traverse((o) => {
        if (!o.isMesh || !o.geometry?.attributes?.position) return;
        solidMeshes.set(o.uuid, o);
        solids.add(o.uuid, { kind: SOLID_KIND[name], geometry: o.geometry, matrixWorld: o.matrixWorld });
      }));
      tiles.addEventListener('dispose-model', ({ scene: model }) => model.traverse((o) => {
        if (!solidMeshes.delete(o.uuid)) return;
        solids.remove(o.uuid);
      }));
    }
    tiles.name = name;
    world.add(tiles.group);
    tilesets.push(tiles);
    if (watching) giveWatcher(tiles);
  }

  // The height above the ellipsoid to load round, before any building says better: the land's
  // height from GSI's elevation tile plus a round geoid height for Japan. Only near enough is needed.
  let heightGuess = 40;
  async function guessHeight() {
    const z = 14, t = tileOf(anchor.lat, anchor.lon, z);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    // Not waited for longer than a lookup door (geo-lookup.js LOOKUP_WAIT_MS): the guess of 40 m does
    await new Promise((resolve) => { img.onload = resolve; img.onerror = resolve; setTimeout(resolve, LOOKUP_WAIT_MS); img.src = `https://cyberjapandata.gsi.go.jp/xyz/dem_png/${z}/${Math.floor(t.x)}/${Math.floor(t.y)}.png`; });
    if (!img.naturalWidth) return;
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    const [r, gr, b] = g.getImageData(Math.min(255, Math.floor((t.x % 1) * 256)), Math.min(255, Math.floor((t.y % 1) * 256)), 1, 1).data;
    const raw = r * 65536 + gr * 256 + b;
    if (raw === 8388608) return;   // no data
    heightGuess = (raw < 8388608 ? raw : raw - 16777216) * 0.01 + 35;
  }

  // ---- the ground under the buildings' feet --------------------------------
  let groundY = null;
  const vtx = new THREE.Vector3(), toEnuNow = new THREE.Matrix4();
  function findGround() {
    const bldgs = tilesets.filter((t) => t.name === 'buildings');
    if (!bldgs.length) return;
    toEnuNow.copy(enu.matrixWorld).invert();
    const ys = [];
    // Every town's buildings: near a border the nearest ones may be the neighbour's
    for (const bldg of bldgs) bldg.group.traverse((o) => {
      if (!o.isMesh) return;
      const pos = o.geometry.attributes.position;
      for (let i = 0; i < pos.count; i += 1) {
        vtx.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).applyMatrix4(toEnuNow);
        if (Math.hypot(vtx.x, vtx.z) < 150) ys.push(vtx.y - world.position.y);
      }
    });
    if (ys.length < 50) return;
    ys.sort((a, b) => a - b);
    const low = ys[Math.floor(ys.length * 0.02)];   // not the single lowest: a stray vertex
    if (groundY === null || Math.abs(low - groundY) > 0.05) { groundY = low; world.position.y = -low; }
  }

  // ---- start ---------------------------------------------------------------
  // The places looked up before, kept in this browser alone: drawn from there when the doors are
  // down (geo-lookup.js). Storage that is refused is as none.
  const memory = {
    get(key) { try { return JSON.parse(globalThis.localStorage?.getItem(`ps-geo:${key}`) ?? 'null'); } catch { return null; } },
    set(key, value) { try { globalThis.localStorage?.setItem(`ps-geo:${key}`, JSON.stringify(value)); } catch { /* not kept */ } },
  };
  // The photo ground needs no lookup: it is on its way before the town is known (2026-12-08: a
  // silent door kept the whole place from showing)
  loadPhoto(GSI_PHOTO);
  const ready = (async () => {
    const found = await lookupBackground(anchor, fetchImpl, { memory });
    if (disposed) return found;
    // The town itself, then the others PLATEAU named near a border
    const towns = [found, ...(Array.isArray(found.others) ? found.others : [])];
    for (const t of towns) if (t.roads) loadRoads(t.roads).catch(() => {});
    if (towns.some((t) => t.buildings || t.furniture)) {
      await guessHeight().catch(() => {});
      if (disposed) return found;
      for (const t of towns) {
        if (t.buildings) addTiles('buildings', t.buildings);
        if (t.furniture) addTiles('furniture', t.furniture);
      }
    }
    gate.models(towns.some((t) => t.buildings));
    return found;
  })();
  // A lookup that failed has nothing more coming
  ready.catch(() => gate.end());

  let frame = 0;
  function update() {
    if (disposed || !shown) return;
    frame += 1;
    roof.toEnu.value.copy(enu.matrixWorld).invert();
    for (const t of tilesets) { t.setResolutionFromRenderer(camera, renderer); t.update(); }
    // The shapes follow their meshes (a tile is placed after it loads, and the whole town is
    // lowered as the ground is found), and a few more of those waiting are made ready
    for (const [key, mesh] of solidMeshes) solids.place(key, mesh.matrixWorld);
    solids.tend();
    if (frame % 30 === 0) {
      findGround();
      for (const root of casters()) root?.traverse?.((o) => { if (o.isMesh) o.castShadow = true; });
    }
  }

  /**
   * Keep the tiles round `points` (world, THREE.Vector3: where the robots stand) loaded, by a
   * camera that draws nothing, straight above them (solids.js's watchOver). With no point the
   * camera stays where it was.
   */
  function watch(points) {
    const over = watchOver(points);
    if (disposed || !over) return;
    watcher.position.set(over.x, over.y + over.heightM, over.z);
    watcher.lookAt(over.x, over.y, over.z);
    watcher.updateMatrixWorld(true);
    if (watching) return;
    watching = true;
    for (const t of tilesets) giveWatcher(t);
  }

  /**
   * The kind of shape ('building', 'furniture') the box of `size` hits standing at `pose`
   * (solids.js's hitOf, poseOf), or null. Null while the background has stepped aside.
   */
  function solidOf(size, pose) {
    if (disposed || !shown) return null;
    return solids.hitOf(size, pose);
  }

  function dispose() {
    if (disposed) return;
    gate.end();
    solids.clear();
    solidMeshes.clear();
    for (const t of tilesets) { world.remove(t.group); t.dispose(); }
    draco.dispose();
    for (const t of [photoTex, farTex, nearTex]) t.dispose();
    ground.geometry.dispose(); ground.material.dispose();
    patch.geometry.dispose(); patch.material.dispose();
    wall.dispose();
    sun.shadow.map?.dispose();
    show(false);
    disposed = true;
    sky.dispose();
    group.removeFromParent();
  }

  return { group, ready, drawn: gate.drawn, update, show, dispose, watch, solidOf, get solidCount() { return solids.size; }, get groundY() { return groundY; }, tilesets };
}
