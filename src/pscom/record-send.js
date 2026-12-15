// Copied from app/src/record-send.js of ps-com (commit 6ee3700).
// Copied 2026-12-15, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * What is sent to the stage when a record is chosen: its **position** (where its robots and things
 * stand: the stage is stood again as the record), its **motion**, or both (2026-12-12; the owner:
 * a robot put on a table top went back to the record's floor when a record of the same robot was
 * read). The same two boxes on PS.com's stage, the Node-RED pane and psbx.
 * **Touches neither three nor the DOM**: a record in, a record out.
 *
 * With the motion alone, what stands stays where it stands. Each robot of the record that moves is
 * given a partner among the ones standing: one of the same product (a version apart is the same),
 * the one of the same name first, else the first put that has no partner yet. Its joints go over as
 * they are. A motion that says where the robot is (a trace's `position` and `yaw`, a route's
 * waypoints) is turned and moved so that it sets out from where the partner was put, facing as it
 * was put; its height is the partner's, plus what the record rose or fell by.
 *
 * The design: docs/superpowers/specs/2026-12-12-record-send-position-motion-design.md (robo).
 */

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const copy = (v) => JSON.parse(JSON.stringify(v));
const round = (v) => Math.round(v * 1e6) / 1e6 + 0;
/** A product without its version: `physical-sandbox/so101:1` and `physical-sandbox/so101` are one. */
const bare = (product) => String(product ?? '').replace(/:[^/:]*$/, '');
/** An angle in (-π, π]. */
function wrap(angle) {
  const turn = 2 * Math.PI;
  const a = ((angle % turn) + turn) % turn;
  return a > Math.PI ? a - turn : a;
}

/** Where a device was put: `{ x, y, z, yaw }` from its pose (ROS: xyz, the yaw about +Z), zeros where it says none. */
function placeOf(device) {
  const xyz = Array.isArray(device?.pose?.xyz) ? device.pose.xyz : [];
  const yaw = device?.pose?.rpy?.[2];
  return { x: isNumber(xyz[0]) ? xyz[0] : 0, y: isNumber(xyz[1]) ? xyz[1] : 0, z: isNumber(xyz[2]) ? xyz[2] : 0, yaw: isNumber(yaw) ? yaw : 0 };
}

/** The move that lays `from` (a place) on `to`: applied to a point of the record, and to a yaw. */
function moverOf(from, to) {
  const turn = to.yaw - from.yaw;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  return {
    point(position) {
      const [x, y, z] = position;
      const [dx, dy] = [x - from.x, y - from.y];
      return [round(to.x + c * dx - s * dy), round(to.y + s * dx + c * dy), round(to.z + ((isNumber(z) ? z : from.z) - from.z))];
    },
    yaw: (yaw) => round(wrap(yaw + turn)),
  };
}

/**
 * A trace moved to set out from `to`. Where it sets out from in the record is what its first sample
 * says; what that sample does not say (joints first, a place later) is where the record put the robot.
 */
function traceFrom(trace, recorded, to) {
  // Nothing says where it is or which way it faces: joints alone, as they are
  if (!trace.samples.some((sample) => Array.isArray(sample.position) || isNumber(sample.yaw))) return copy(trace.samples);
  const first = trace.samples[0];
  const at = Array.isArray(first.position) ? first.position : [];
  const from = {
    x: isNumber(at[0]) ? at[0] : recorded.x,
    y: isNumber(at[1]) ? at[1] : recorded.y,
    z: isNumber(at[2]) ? at[2] : recorded.z,
    yaw: isNumber(first.yaw) ? first.yaw : recorded.yaw,
  };
  const move = moverOf(from, to);
  return trace.samples.map((sample) => ({
    ...copy(sample),
    ...(Array.isArray(sample.position) ? { position: move.point(sample.position) } : {}),
    ...(isNumber(sample.yaw) ? { yaw: move.yaw(sample.yaw) } : {}),
  }));
}

/**
 * @param {object} record a record (version 3: equipment.devices, names, routes, traces)
 * @param {{ id: string, name?: string, product: string, pose?: object }[]} placed what stands now, in
 *        the order it was put (`name`: what it answers to outside, its id when it has none)
 * @param {{ position?: boolean, motion?: boolean, keepUnmatched?: boolean }} [what] the two boxes; both
 *        on when left out. `keepUnmatched` (motion alone): the robots of the record with no partner
 *        stay in what is played, their motion as recorded — for a player whose messages go on to
 *        something else (Node-RED's `ps play` into `mqtt out`), where nothing standing is no reason
 *        to send nothing
 * @returns {{ stand: boolean, record: object | null, matched: { from: string, to: string }[], unmatched: string[] }}
 *   `stand`: whether the stage is stood again as the record. `record`: what is played (null when
 *   nothing is sent). `matched` and `unmatched` (motion alone): which robot of the record moves which
 *   one standing, and which have none to move, by the names they answer to.
 */
export function sendPlan(record, placed, { position = true, motion = true, keepUnmatched = false } = {}) {
  if (position) {
    return { stand: true, record: motion ? copy(record) : { ...copy(record), routes: [], traces: [] }, matched: [], unmatched: [] };
  }
  if (!motion) return { stand: false, record: null, matched: [], unmatched: [] };

  const devices = Array.isArray(record?.equipment?.devices) ? record.equipment.devices : [];
  const routes = Array.isArray(record?.routes) ? record.routes : [];
  const traces = Array.isArray(record?.traces) ? record.traces : [];
  // The name each device of the record answers to: the one written for it, else its id
  const nameOf = new Map(devices.map((device) => [device.id, device.id]));
  for (const [name, id] of Object.entries(record?.names ?? {})) if (nameOf.has(id)) nameOf.set(id, name);
  const moves = new Set([...routes.map((route) => route.deviceId), ...traces.map((trace) => trace.deviceId)]);

  // A partner for each robot of the record that moves: the same name first, then the first put
  const standing = placed.map((device) => ({ ...device, name: device.name ?? device.id }));
  const taken = new Set();
  const partnerOf = new Map();
  const movers = devices.filter((device) => moves.has(device.id));
  const sameProduct = (a, b) => bare(a.product) === bare(b.product);
  for (const device of movers) {
    const named = standing.find((s) => !taken.has(s.id) && sameProduct(s, device) && (s.name === nameOf.get(device.id) || s.id === device.id));
    if (named) { partnerOf.set(device.id, named); taken.add(named.id); }
  }
  for (const device of movers) {
    if (partnerOf.has(device.id)) continue;
    const next = standing.find((s) => !taken.has(s.id) && sameProduct(s, device));
    if (next) { partnerOf.set(device.id, next); taken.add(next.id); }
  }

  const recordedOf = new Map(devices.map((device) => [device.id, placeOf(device)]));
  // The ones with no partner, kept as the record has them when asked to
  const kept = keepUnmatched ? movers.filter((device) => !partnerOf.has(device.id)) : [];
  const keptIds = new Set(kept.map((device) => device.id));
  const sent = {
    ...copy(record),
    equipment: {
      ...copy(record?.equipment ?? {}),
      devices: [...standing.map(({ name, ...device }) => copy(device)), ...kept.map((device) => copy(device))],
    },
    names: Object.fromEntries([...standing.map((device) => [device.name, device.id]), ...kept.map((device) => [nameOf.get(device.id), device.id])]),
    routes: routes.filter((route) => partnerOf.has(route.deviceId) || keptIds.has(route.deviceId)).map((route) => {
      if (keptIds.has(route.deviceId)) return copy(route);
      const partner = partnerOf.get(route.deviceId);
      // A route sets out from where its robot stood in the record
      const move = moverOf(recordedOf.get(route.deviceId), placeOf(partner));
      return {
        ...copy(route),
        routeId: `r-${partner.id}`,
        deviceId: partner.id,
        waypoints: (route.waypoints ?? []).map((point) => ({ ...copy(point), position: move.point(point.position) })),
      };
    }),
    traces: traces.filter((trace) => partnerOf.has(trace.deviceId) || keptIds.has(trace.deviceId)).map((trace) => {
      if (keptIds.has(trace.deviceId)) return copy(trace);
      const partner = partnerOf.get(trace.deviceId);
      return { ...copy(trace), deviceId: partner.id, samples: traceFrom(trace, recordedOf.get(trace.deviceId), placeOf(partner)) };
    }),
  };
  return {
    stand: false,
    record: sent,
    matched: movers.filter((device) => partnerOf.has(device.id)).map((device) => ({ from: nameOf.get(device.id), to: partnerOf.get(device.id).name })),
    unmatched: movers.filter((device) => !partnerOf.has(device.id)).map((device) => nameOf.get(device.id)),
  };
}

/**
 * A record read from a dataset (Hugging Face, a LeRobot folder, an Isaac Lab file: lerobot-read.js's
 * `recordOf`, `device: 'lerobot'`) says no place: its robot stands at the middle of the floor only
 * because it has to stand somewhere.
 */
export function saysNoPlace(record) {
  return record?.device === 'lerobot';
}

/**
 * The two boxes as they apply to `record` on what stands (2026-12-15, the owner, case A): a record
 * that says no place, chosen with both boxes while a robot of its product stands, goes with its
 * motion alone, so the robot put by hand moves where it stands (as psbx's earlier stage did); with
 * none of its product standing, and for any other record, the boxes are as they were asked.
 *
 * @param {object} record
 * @param {{ product?: string }[]} placed what stands
 * @param {{ position: boolean, motion: boolean }} what
 * @returns {{ position: boolean, motion: boolean }}
 */
export function boxesFor(record, placed, { position = true, motion = true } = {}) {
  if (!position || !motion || !saysNoPlace(record)) return { position, motion };
  const devices = Array.isArray(record?.equipment?.devices) ? record.equipment.devices : [];
  const standing = (Array.isArray(placed) ? placed : []).map((device) => bare(device?.product));
  return devices.some((device) => standing.includes(bare(device?.product))) ? { position: false, motion: true } : { position, motion };
}

/**
 * What a list of records does when one is chosen, for the two boxes: whether it stands the record
 * in place of what stands, and what it then replays — the record (`'record'`), its motion on what
 * stands (`'standing'`: sendPlan with the position off), or nothing (null).
 *
 * @param {{ position: boolean, motion: boolean, same: boolean }} what `same`: the record chosen is
 *        the one standing. Sent with its motion it is not stood again (what was put by hand on it
 *        stays, as before the boxes); its position alone puts it back as the record has it
 * @returns {{ stand: boolean, replay: 'record' | 'standing' | null }}
 */
export function sendSteps({ position, motion, same }) {
  if (position) return { stand: !same || !motion, replay: motion ? 'record' : null };
  return { stand: false, replay: motion ? 'standing' : null };
}
