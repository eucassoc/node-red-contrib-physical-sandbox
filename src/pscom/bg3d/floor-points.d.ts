// The types of floor-points.js (copied from PS.com as plain JavaScript), for the hub's TypeScript.
// Not a copy: written here, as the TypeScript this file was before it moved to PS.com.
export type Point3 = { x: number; y: number; z: number };

export type FloorFromPoints =
  | { matrix: number[]; corners: Point3[]; edgesM: [number, number] }
  | { refused: 'bad' | 'mirrored' | 'notPlane' | 'reversed' };

/** A corner further than this share of the mean edge from the plane of the other three is not on the floor. */
export const OFF_PLANE_RATIO: number;

export function floorFromPoints(
  points: Point3[], edgesM: [number, number],
  opts: { eye: Point3; known?: { corners: Point3[]; edgesM: [number, number] } },
): FloorFromPoints;
