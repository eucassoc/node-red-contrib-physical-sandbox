/**
 * The box of the central points of a cloud (`xyz`: x, y, z, x, y, z, ...): on each axis from the
 * `share` quantile to the 1 − `share` one. A 3DGS carries floaters far off its room; the view is
 * fitted to this box instead of the whole one. **Pure.**
 */
export function centralBox(xyz: ArrayLike<number>, share: number): { min: [number, number, number]; max: [number, number, number] } | null {
  const n = Math.floor(xyz.length / 3);
  if (n === 0) return null;
  const min: [number, number, number] = [0, 0, 0];
  const max: [number, number, number] = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    const values = new Float64Array(n);
    for (let i = 0; i < n; i++) values[i] = xyz[i * 3 + axis];
    values.sort();
    const at = (q: number) => values[Math.min(n - 1, Math.max(0, Math.round(q * (n - 1))))];
    min[axis] = n < 20 ? values[0] : at(share);
    max[axis] = n < 20 ? values[n - 1] : at(1 - share);
  }
  return { min, max };
}
