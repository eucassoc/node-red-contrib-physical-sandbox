/**
 * 「比べる」 before anything is drawn: the motion of a robot of a record, which robot of two records
 * is compared, its joints at a time, the rows of compare.csv, the colours. The numbers themselves
 * are compare.js's (PS.com's, following psbx's comparison).
 *
 * **Touches neither three nor the DOM.**
 */

type Json = Record<string, any>;

/** A motion as compare.js takes it: seconds from its first sample, and each joint's value at them. */
export interface Motion { t: number[]; joints: Record<string, number[]> }

/** A robot of record A and its partner in record B. `name`: what A's answers to outside. */
export interface Candidate { a: string; b: string; name: string; product: string }

export interface Pose { xyz: [number, number, number]; rpy: [number, number, number] }

/** A line of compare.csv (psbx report.py `_rows`). */
export interface CsvRow { item: string; value: number | null; unit: string; at_s: number | null; note: string }

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A product without its version: `physical-sandbox/so101:1` and `physical-sandbox/so101` are one (record-send.js). */
export const bare = (product: unknown): string => String(product ?? '').replace(/:[^/:]*$/, '');

/** Whether this is a record the pane compares: schema version 3, with its devices and its traces. */
export function isRecord(record: unknown): record is Json {
  return isObject(record) && record.schemaVersion === 3 && Array.isArray(record.equipment?.devices) && Array.isArray(record.traces);
}

const devicesOf = (record: Json): Json[] => (Array.isArray(record?.equipment?.devices) ? record.equipment.devices.filter((d: unknown) => isObject(d) && typeof d.id === 'string') : []);

/**
 * The joints' motion of a device of a record, or null when its traces name no joint. Every joint
 * named in any sample is in it: its value is held from the last sample that named it (before it was
 * first named, its first value). The samples are taken in the order of their times; one with no time
 * or no joint is left out, and of two at one time the first is kept.
 */
export function motionOf(record: Json, deviceId: string): Motion | null {
  const samples: { t: number; joints: Json }[] = [];
  for (const trace of Array.isArray(record?.traces) ? record.traces : []) {
    if (trace?.deviceId !== deviceId || !Array.isArray(trace.samples)) continue;
    for (const sample of trace.samples) {
      if (!isNumber(sample?.t) || !isObject(sample.joints)) continue;
      const joints = Object.fromEntries(Object.entries(sample.joints).filter(([, v]) => isNumber(v)));
      if (Object.keys(joints).length) samples.push({ t: sample.t, joints });
    }
  }
  // Several traces of one device are read as one, by their times; of two samples at one time the first is kept
  samples.sort((p, q) => p.t - q.t);
  const kept = samples.filter((sample, i) => i === 0 || sample.t > samples[i - 1].t);
  if (!kept.length) return null;
  const names = [...new Set(kept.flatMap((sample) => Object.keys(sample.joints)))];
  const joints: Record<string, number[]> = {};
  for (const name of names) {
    let last: number = kept.find((sample) => name in sample.joints)!.joints[name];
    joints[name] = kept.map((sample) => {
      if (name in sample.joints) last = sample.joints[name];
      return last;
    });
  }
  return { t: kept.map((sample) => sample.t - kept[0].t), joints };
}

export const durationOf = (motion: Motion): number => motion.t[motion.t.length - 1] - motion.t[0];

/** The joints' values at `t` seconds: linear between samples, the first and the last held (as compare.js lays a motion on its clock). */
export function jointsAt(motion: Motion, t: number): Record<string, number> {
  const times = motion.t;
  const last = times.length - 1;
  let lo = 0;
  while (lo < last && times[lo + 1] <= t) lo += 1;
  const share = t <= times[0] || lo === last ? 0 : (t - times[lo]) / (times[lo + 1] - times[lo]);
  const out: Record<string, number> = {};
  for (const [name, values] of Object.entries(motion.joints)) {
    out[name] = share > 0 ? values[lo] + (values[lo + 1] - values[lo]) * share : values[lo];
  }
  return out;
}

/** The name each device of a record answers to outside: the one written for it, else its id. */
function namesOf(record: Json): Map<string, string> {
  const nameOf = new Map(devicesOf(record).map((device) => [device.id as string, device.id as string]));
  for (const [name, id] of Object.entries(record?.names ?? {})) if (typeof id === 'string' && nameOf.has(id)) nameOf.set(id, name);
  return nameOf;
}

/**
 * The robots that can be compared: each device of A with a joint trace and its partner in B, one
 * with a joint trace and the same product (a version apart is the same). The partner is the one of
 * the same outside name first, else the first of B with none yet — record-send.js's rule.
 */
export function candidates(a: Json, b: Json): Candidate[] {
  const moving = (record: Json) => devicesOf(record).filter((device) => typeof device.product === 'string' && motionOf(record, device.id) !== null);
  const [movers, others] = [moving(a), moving(b)];
  const [nameA, nameB] = [namesOf(a), namesOf(b)];
  const taken = new Set<string>();
  const partnerOf = new Map<string, Json>();
  const same = (p: Json, q: Json) => bare(p.product) === bare(q.product);
  for (const device of movers) {
    const named = others.find((o) => !taken.has(o.id) && same(o, device) && (nameB.get(o.id) === nameA.get(device.id) || o.id === device.id));
    if (named) { partnerOf.set(device.id, named); taken.add(named.id); }
  }
  for (const device of movers) {
    if (partnerOf.has(device.id)) continue;
    const next = others.find((o) => !taken.has(o.id) && same(o, device));
    if (next) { partnerOf.set(device.id, next); taken.add(next.id); }
  }
  return movers.filter((device) => partnerOf.has(device.id))
    .map((device) => ({ a: device.id, b: partnerOf.get(device.id)!.id, name: nameA.get(device.id)!, product: device.product }));
}

/**
 * The scene's device that stands for a candidate (the one hidden while comparing, the one a pick is
 * told by): a robot of its product with the same id, else the same outside name, else the first.
 */
export function standingOf(scene: { devices?: Json[]; names?: Record<string, string> } | null, candidate: Candidate): string | null {
  const robots = (scene?.devices ?? []).filter((d) => d && d.type !== 'item' && typeof d.id === 'string' && bare(d.product) === bare(candidate.product));
  const names = scene?.names ?? {};
  const named = Object.hasOwn(names, candidate.name) ? names[candidate.name] : undefined;
  return (robots.find((d) => d.id === candidate.a) ?? robots.find((d) => d.id === named) ?? robots[0])?.id ?? null;
}

/**
 * Which candidate is compared: the one whose standing device is picked, else the first. `said`:
 * there were several and none was picked, so the pane says which it took.
 */
export function chooseCandidate(list: Candidate[], standing: (string | null)[], picked: string | null): { candidate: Candidate; said: boolean } | null {
  if (!list.length) return null;
  const at = picked === null ? -1 : standing.indexOf(picked);
  if (at >= 0 && at < list.length) return { candidate: list[at], said: false };
  return { candidate: list[0], said: list.length > 1 };
}

const xyzOf = (v: unknown): [number, number, number] => (Array.isArray(v) && v.length === 3 && v.every(isNumber) ? [v[0], v[1], v[2]] : [0, 0, 0]);

/** Where a record put a device (ROS), zeros where it says none. */
export function poseOfDevice(record: Json, deviceId: string): Pose {
  const pose = devicesOf(record).find((device) => device.id === deviceId)?.pose;
  return { xyz: xyzOf(pose?.xyz), rpy: xyzOf(pose?.rpy) };
}

/** Where a robot of the scene stands now (ROS), or null when the scene has none of that id or it says no place. */
export function poseOfStanding(scene: { devices?: Json[] } | null, id: string | null): Pose | null {
  const pose = id === null ? null : (scene?.devices ?? []).find((d) => d && d.id === id)?.pose;
  return pose && Array.isArray(pose.xyz) ? { xyz: xyzOf(pose.xyz), rpy: xyzOf(pose.rpy) } : null;
}

/** What compare.js places the robot by: where its base stands on the floor and its yaw. */
export const placedOf = (pose: Pose): { x: number; y: number; yaw: number } => ({ x: pose.xyz[0], y: pose.xyz[1], yaw: pose.rpy[2] });

/** What a record is called: its file, or its PS.com name and version (the hub's `record/opened` source). */
export function labelOfSource(source: Json | null | undefined): string {
  if (typeof source?.file === 'string') return source.file;
  if (typeof source?.ref === 'string') return source.version === undefined || source.version === null ? source.ref : `${source.ref}:${source.version}`;
  return '';
}

// ---- the colours ----

/** The eight colours offered for each of the two robots. */
export const PALETTE = ['#ff8a3d', '#3d8bff', '#2fbf71', '#e5484d', '#a25ddc', '#f2c037', '#17b8be', '#8a8f98'] as const;
export const DEFAULT_COLOURS = { a: '#ff8a3d', b: '#3d8bff' } as const;
export const isColour = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

// ---- what is shown and written ----

/** A number of the table: three significant digits, a dash when it is not known. */
export function shownNumber(value: unknown): string {
  if (!isNumber(value)) return '—';
  const text = String(Number(value.toPrecision(3)));
  // Never as 1.23e-6: written out
  return text.includes('e') ? Number(value.toPrecision(3)).toFixed(20).replace(/0+$/, '').replace(/\.$/, '') : text;
}

/** The chart's line (an SVG path) through the tool gap over the time, in a box `width` by `height`. */
export function chartPath(series: { t: number[]; tool_gap_m: number[] }, width: number, height: number, scale?: number): string {
  const { t, tool_gap_m: gap } = series;
  if (!Array.isArray(t) || t.length < 2) return '';
  const span = t[t.length - 1] - t[0] || 1;
  // `scale`: the gap drawn at the top, when several lines share the box
  const top = (scale ?? Math.max(...gap)) || 1;
  const round = (v: number) => Math.round(v * 100) / 100;
  return t.map((time, i) => `${i ? 'L' : 'M'}${round(((time - t[0]) / span) * width)},${round(height - (gap[i] / top) * height)}`).join(' ');
}

/** One arm of a robot with two or more (compare.js's `chains`): its name and its own tool-tip gap. */
export interface Arm { name: string; tip_link: string; max: number; mean: number; at_s: number; tool_gap_m: number[] }

/** The arms a comparison has figures for, in the bundle's order; none for a robot with one tool. */
export function armsOf(d: Json): Arm[] {
  return Object.entries((d?.chains ?? {}) as Record<string, Omit<Arm, 'name'>>).map(([name, c]) => ({ name, ...c }));
}

/** The colours of the arms' lines in the chart: none of them one a robot can be given (PALETTE). */
export const ARM_COLOURS = ['#e8eaee', '#ff7ab6', '#b6f07a', '#c9a7ff'] as const;

/**
 * The rows of compare.csv: every scalar of the comparison and each thing it cannot tell yet, as
 * psbx's report writes them (report.py `_rows`), without the site's rows (the pane has no site quality).
 */
export function csvRows(d: Json): CsvRow[] {
  const rows: CsvRow[] = [];
  const add = (item: string, value: number | null, unit: string, at: number | null = null, note = '') => { rows.push({ item, value, unit, at_s: at, note }); };
  const tool = d.tool_deviation_m;
  add('step', d.step_s, 's');
  add('tool_deviation.max', tool.max, 'm', tool.at_s);
  add('tool_deviation.mean', tool.mean, 'm');
  add('shape_deviation', d.shape_deviation_m, 'm');
  for (const [name, j] of Object.entries(d.joints as Record<string, Json>)) {
    add(`joints.${name}.max`, j.max_rad, 'rad', j.at_s);
    add(`joints.${name}.mean`, j.mean_rad, 'rad');
  }
  for (const [k, v] of Object.entries(d.duration_s as Record<string, number>)) add(`duration.${k}`, v, 's');
  for (const [k, v] of Object.entries(d.jerk as Record<string, number | null>)) add(`jerk.${k}`, v, 'm/s^3');
  // The note is psbx's own, so that the two files read the same
  if (d.grip_threshold !== null && d.grip_threshold !== undefined) add('grip_threshold', d.grip_threshold, 'rad', null, 'グリッパーがこの値を下回ったときを、つかむ瞬間とする');
  const foundNone = d.unknown.includes('grasps');
  for (const [k, v] of Object.entries(d.grasp_counts as Record<string, number>)) add(`grasp_count.${k}`, v, 'count', null, foundNone ? d.unknown_reasons.grasps ?? '' : '');
  (d.grasps as Json[]).forEach((g, i) => {
    add(`grasps.${i}.tool_gap`, g.tool_gap_m, 'm', g.a_s);
    add(`grasps.${i}.b_s`, g.b_s, 's');
  });
  for (const name of d.unknown as string[]) add(`unknown.${name}`, null, '', null, d.unknown_reasons[name] ?? '');
  // A robot with two or more arms: each arm's own gap, after every row written before (the tip link in the note)
  for (const arm of armsOf(d)) {
    add(`chains.${arm.name}.tool_deviation.max`, arm.max, 'm', arm.at_s, arm.tip_link);
    add(`chains.${arm.name}.tool_deviation.mean`, arm.mean, 'm');
  }
  return rows;
}

/** compare.csv's text: `item,value,unit,at_s,note`, a value that is not known left empty. */
export function csvText(rows: CsvRow[]): string {
  const field = (v: unknown): string => {
    const text = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [['item', 'value', 'unit', 'at_s', 'note'], ...rows.map((r) => [r.item, r.value, r.unit, r.at_s, r.note])];
  return lines.map((line) => line.map(field).join(',')).join('\r\n') + '\r\n';
}
