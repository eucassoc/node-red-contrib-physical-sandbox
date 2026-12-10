/**
 * The floor of a 3D background (a 3DGS or a USD), from the 4 corners clicked on it as points of the
 * file's own space and the lengths of edges 1→2 and 2→3 — the same 「床を決定」 as on a picture
 * (4 corners, clockwise from corner 1, and 2 lengths). Its answer is where the file stands on the
 * site: a matrix from the file's coordinates to the site's (metres, +Y up), corner 1 at the origin,
 * 1→2 along +X and the floor on Y = 0 (pose-solve.js's floorScaleFromEdge order: (0,0,0), (a,0,0),
 * (a,0,b), (0,0,b)). **Pure**: no three.js, no files.
 *
 * A 3DGS has no "up" of its own (it is often -Y): up is the side the eye looks from, the corners
 * running clockwise as it sees them. Its unit is not known either: the scale is edge 1→2 over the
 * clicked 1→2, and 2→3 is measured with that scale (the length typed for it is not used, as the
 * picture's floor works its 2→3 out of the picture).
 */
export type Point3 = { x: number; y: number; z: number };

export type FloorFromPoints =
  | { matrix: number[]; corners: Point3[]; edgesM: [number, number] }
  | { refused: 'bad' | 'mirrored' | 'notPlane' | 'reversed' };

/** A corner further than this share of the mean edge from the plane of the other three is not on the floor. */
export const OFF_PLANE_RATIO = 0.05;
// Two corners closer than this share of the mean edge are one; a corner's turn smaller than this
// (the sine of the angle between its edges) is a straight line
const TOGETHER_RATIO = 0.02;
const STRAIGHT_SINE = 0.05;

const sub = (a: Point3, b: Point3): Point3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a: Point3, b: Point3): Point3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (a: Point3, k: number): Point3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot = (a: Point3, b: Point3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Point3, b: Point3): Point3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const length = (a: Point3): number => Math.hypot(a.x, a.y, a.z);
const unit = (a: Point3): Point3 => scale(a, 1 / length(a));
const isPoint = (p: unknown): p is Point3 => typeof p === 'object' && p !== null
  && [(p as Point3).x, (p as Point3).y, (p as Point3).z].every((v) => typeof v === 'number' && Number.isFinite(v));
const isLength = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const mm = (v: number): number => Math.round(v * 1000) / 1000;

/**
 * The site's floor from 4 clicked points of the file (`points`, corners 1 to 4), the lengths of
 * edges 1→2 and 2→3 in metres, and where the clicks were made from (`eye`, in the file's
 * coordinates). With `known` (an opened record's floor, in the site's coordinates) the points are
 * fitted to its corners instead, and its lengths are kept.
 * Refused: `bad` (a length or a point that is not one), `notPlane` (two corners together, three in
 * a line, or one off the plane), `mirrored` (anticlockwise as the eye sees them), `reversed` (the
 * other way round from the known floor's corners).
 */
export function floorFromPoints(
  points: Point3[], edgesM: [number, number],
  opts: { eye: Point3; known?: { corners: Point3[]; edgesM: [number, number] } },
): FloorFromPoints {
  if (!Array.isArray(points) || points.length !== 4 || !points.every(isPoint) || !isPoint(opts?.eye)) return { refused: 'bad' };
  const known = opts.known;
  if (known && !(Array.isArray(known.corners) && known.corners.length === 4 && known.corners.every(isPoint))) return { refused: 'bad' };
  if (!known && !(Array.isArray(edgesM) && edgesM.length === 2 && edgesM.every(isLength))) return { refused: 'bad' };
  const p = points.map(({ x, y, z }) => ({ x, y, z }));

  // The plane: through the centre, its normal by Newell's sum (it points to the side that sees
  // the corners anticlockwise)
  const edges = p.map((a, i) => sub(p[(i + 1) % 4], a));
  const meanEdge = edges.reduce((sum, e) => sum + length(e), 0) / 4;
  if (!(meanEdge > 0)) return { refused: 'notPlane' };
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) if (length(sub(p[i], p[j])) < TOGETHER_RATIO * meanEdge) return { refused: 'notPlane' };
  }
  for (let i = 0; i < 4; i++) {
    const a = edges[(i + 3) % 4], b = edges[i];
    if (length(cross(a, b)) / (length(a) * length(b)) < STRAIGHT_SINE) return { refused: 'notPlane' };
  }
  let newell: Point3 = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 4; i++) newell = add(newell, cross(p[i], p[(i + 1) % 4]));
  if (!(length(newell) > 0)) return { refused: 'notPlane' };
  const normal = unit(newell);
  const centre = scale(p.reduce(add), 1 / 4);
  // Each corner against the plane of the other three: a corner pushed off moves by all of its slip
  // there (against the best plane of the four it would show only a quarter of it)
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = [p[(i + 1) % 4], p[(i + 2) % 4], p[(i + 3) % 4]];
    const n = cross(sub(b, a), sub(c, a));
    if (Math.abs(dot(sub(p[i], a), unit(n))) > OFF_PLANE_RATIO * meanEdge) return { refused: 'notPlane' };
  }

  // Clockwise as the eye sees them: the eye is on the side the normal points away from. Up is there
  if (dot(sub(opts.eye, centre), normal) >= 0) return { refused: 'mirrored' };
  const up = scale(normal, -1);

  // The corners on the plane, and the frame of the file's floor: origin corner 1, x along 1→2
  const onPlane = p.map((q) => sub(q, scale(up, dot(sub(q, centre), up))));
  const xAxis = unit(sub(onPlane[1], onPlane[0]));
  const zAxis = cross(xAxis, up);
  /** A file point in the file floor's own frame (file units): x along 1→2, y up, z towards corner 4. */
  const local = (q: Point3): Point3 => { const d = sub(q, onPlane[0]); return { x: dot(d, xAxis), y: dot(d, up), z: dot(d, zAxis) }; };
  const flat = onPlane.map(local);

  // file → site, as: site = s · R · (file - origin) + t, with R the rows (rx, ry, rz)
  let s: number, rx: Point3, ry: Point3, rz: Point3, t: Point3;
  if (!known) {
    s = edgesM[0] / flat[1].x;
    [rx, ry, rz] = [xAxis, up, zAxis];
    t = { x: 0, y: 0, z: 0 };
  } else {
    // A 2D fit of the floor's corners (x, z) to the known corners (x, z), with a scale and no mirror
    const target = known.corners;
    const cf = flat.reduce((a, q) => ({ x: a.x + q.x / 4, y: 0, z: a.z + q.z / 4 }), { x: 0, y: 0, z: 0 });
    const ct = target.reduce((a, q) => ({ x: a.x + q.x / 4, y: a.y + q.y / 4, z: a.z + q.z / 4 }), { x: 0, y: 0, z: 0 });
    let sxx = 0, sxz = 0, szx = 0, szz = 0, norm = 0;
    flat.forEach((q, i) => {
      const a = { x: q.x - cf.x, z: q.z - cf.z }, b = { x: target[i].x - ct.x, z: target[i].z - ct.z };
      sxx += a.x * b.x; sxz += a.x * b.z; szx += a.z * b.x; szz += a.z * b.z;
      norm += a.x * a.x + a.z * a.z;
    });
    // The best turn without a mirror, and with one: the mirror fitting better is the other order
    const proper = Math.hypot(sxx + szz, sxz - szx);
    const mirror = Math.hypot(sxx - szz, sxz + szx);
    if (mirror > proper) return { refused: 'reversed' };
    const angle = Math.atan2(sxz - szx, sxx + szz);
    s = proper / norm;
    const [c, sn] = [Math.cos(angle), Math.sin(angle)];
    // local (x, z) turned by angle: x' = c·x − sn·z, z' = sn·x + c·z, then moved onto the known centre
    rx = sub(scale(xAxis, c), scale(zAxis, sn));
    rz = add(scale(xAxis, sn), scale(zAxis, c));
    ry = up;
    const cfFile = add(onPlane[0], add(scale(xAxis, cf.x), scale(zAxis, cf.z)));
    // site = s·R·(file − cfFile) + ct, written as s·R·(file − onPlane[0]) + t
    const shift = sub(onPlane[0], cfFile);
    t = add(ct, { x: s * dot(rx, shift), y: s * dot(ry, shift), z: s * dot(rz, shift) });
  }
  const o = onPlane[0];
  const rows = [rx, ry, rz];
  const translation = rows.map((r, i) => [t.x, t.y, t.z][i] - s * dot(r, o));
  // Column-major (three.js Matrix4.elements)
  const matrix = [
    s * rx.x, s * ry.x, s * rz.x, 0,
    s * rx.y, s * ry.y, s * rz.y, 0,
    s * rx.z, s * ry.z, s * rz.z, 0,
    translation[0], translation[1], translation[2], 1,
  ];
  const toSite = (q: Point3): Point3 => ({
    x: matrix[0] * q.x + matrix[4] * q.y + matrix[8] * q.z + matrix[12],
    y: matrix[1] * q.x + matrix[5] * q.y + matrix[9] * q.z + matrix[13],
    z: matrix[2] * q.x + matrix[6] * q.y + matrix[10] * q.z + matrix[14],
  });
  if (known) return { matrix, corners: known.corners.map(({ x, y, z }) => ({ x, y, z })), edgesM: [known.edgesM[0], known.edgesM[1]] };
  const corners = onPlane.map(toSite).map(({ x, z }, i) => (i === 0 ? { x: 0, y: 0, z: 0 } : { x, y: 0, z }));
  return { matrix, corners, edgesM: [edgesM[0], mm(length(sub(corners[2], corners[1])))] };
}
