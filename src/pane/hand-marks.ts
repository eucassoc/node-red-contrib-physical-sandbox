/**
 * What the hand's marks are made of, and which robot a ray picks — as PS.com's app.js does both
 * (robotDistance, pickMover, dashedRing, path-band.js), in numbers only so the stage wraps them
 * in three's geometries.
 *
 * **Faces, not lines**: WebGL draws a line one pixel wide in nearly every implementation, too
 * thin to see against a floor (PS.com app.js dashedRing). The pane's first marks were lines, and
 * could not be seen (2026-12-09).
 */
import { bandFromPolyline } from '../pscom/path-band.js';

type V3 = [number, number, number];

/** A ray in three's world (y up): where it starts and which way it goes (unit length). */
export interface Ray { origin: V3; direction: V3 }
/** A robot as a cylinder standing on its feet (three's world, y up). */
export interface Standing { id: string; at: V3; radius: number; height: number }

/**
 * How far along the ray it meets the robot's cylinder, or null when it misses (PS.com app.js
 * robotDistance). The triangles are not tested: a cylinder is a little wider than the robot,
 * which is easier to aim at, and hover and click always agree.
 */
export function cylinderDistance(ray: Ray, s: Standing): number | null {
  const [ox, oy, oz] = ray.origin;
  const [dx, dy, dz] = ray.direction;
  const px = ox - s.at[0];
  const pz = oz - s.at[2];
  // Dropped to the floor and solved against the circle
  const a = dx * dx + dz * dz;
  const b = 2 * (px * dx + pz * dz);
  const c = px * px + pz * pz - s.radius * s.radius;
  let near: number;
  let far: number;
  if (a < 1e-9) {
    // Straight up or down: only being inside the circle decides it
    if (c > 0) return null;
    near = 0;
    far = Infinity;
  } else {
    const discriminant = b * b - 4 * a * c;
    if (discriminant < 0) return null;
    const root = Math.sqrt(discriminant);
    near = (-b - root) / (2 * a);
    far = (-b + root) / (2 * a);
  }
  if (far < 0) return null;   // behind the eye
  near = Math.max(near, 0);
  // Whether the ray's height over that span overlaps the robot's
  const yMin = s.at[1];
  const yMax = yMin + s.height;
  const yNear = oy + dy * near;
  const yFar = Number.isFinite(far) ? oy + dy * far : oy + dy * 1e4;
  if (Math.max(yNear, yFar) < yMin || Math.min(yNear, yFar) > yMax) return null;
  return near;
}

/** The id of the nearest robot the ray hits, or null (PS.com app.js pickMover). */
export function nearestHit(ray: Ray, standing: Standing[]): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const s of standing) {
    const distance = cylinderDistance(ray, s);
    if (distance !== null && distance < bestDistance) { best = s.id; bestDistance = distance; }
  }
  return best;
}

export interface Faces { positions: number[]; indices: number[] }

/**
 * A dotted ring of faces lying on the floor, in ROS (x, y; z 0): PS.com app.js dashedRing, whose
 * ring lies in three's x-z. `width` goes inward from `radius`.
 */
export function dashedRingOnFloor({ radius = 1, width = 0.12, dashes = 16 }: { radius?: number; width?: number; dashes?: number } = {}): Faces {
  const inner = radius - width;
  const positions: number[] = [];
  const indices: number[] = [];
  const step = (Math.PI * 2) / (dashes * 2);
  const sub = 3;   // arc segments a dash: fewer reads as a polygon
  for (let dash = 0; dash < dashes; dash += 1) {
    const start = dash * 2 * step;
    const base = positions.length / 3;
    for (let i = 0; i <= sub; i += 1) {
      const angle = start + step * (i / sub);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      positions.push(cos * inner, sin * inner, 0, cos * radius, sin * radius, 0);
    }
    for (let i = 0; i < sub; i += 1) {
      const v = base + i * 2;
      indices.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    }
  }
  return { positions, indices };
}

/** PS.com app.js: the ring where a robot is sent, the smaller one while a place is pointed at, and the dotted way to it. */
export const TARGET_RING = { radius: 0.34, width: 0.036, dashes: 18 };
export const AIM_RING = { radius: 0.24, width: 0.030, dashes: 14 };
export const AIM_PATH = { width: 0.032, dash: 0.11, gap: 0.08 };
/** PS.com app.js showPaths: the ring at a corner the machine cannot take. */
export const CANNOT_RING = { radius: 0.3, width: 0.05, dashes: 12 };
/** PS.com app.js MACHINE_PATH_STYLE: the way a machine drives, solid. */
export const DRIVE_PATH = { width: 0.05 };
/** PS.com updatePathLine: no way is drawn to a point nearer than this [m]. */
export const AIM_PATH_MIN_M = 0.2;

/**
 * A band of faces along a way on the floor, in ROS (x, y; z just over 0): path-band.js
 * bandFromPolyline, whose band lies in three's x-z. Dotted when `dash` is given.
 */
export function bandOnFloor(way: [number, number][], style: { width: number; dash?: number; gap?: number; lift?: number }): Faces {
  const band = bandFromPolyline(way.map(([x, y]) => ({ x, y: 0, z: y })), style) as Faces;
  const positions: number[] = [];
  for (let i = 0; i < band.positions.length; i += 3) positions.push(band.positions[i], band.positions[i + 2], band.positions[i + 1]);
  return { positions, indices: band.indices };
}
