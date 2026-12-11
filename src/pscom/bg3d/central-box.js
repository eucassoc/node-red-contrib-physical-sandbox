// Copied from app/src/bg3d/central-box.js of ps-com (commit 533b010).
// Copied 2026-12-11, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * The box of the central points of a cloud (`xyz`: x, y, z, x, y, z, ...): on each axis from the
 * `share` quantile to the 1 − `share` one. A 3DGS carries floaters far off its room; the view is
 * fitted to this box instead of the whole one. **Pure.**
 */
export function centralBox(xyz, share) {
    const n = Math.floor(xyz.length / 3);
    if (n === 0)
        return null;
    const min = [0, 0, 0];
    const max = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
        const values = new Float64Array(n);
        for (let i = 0; i < n; i++)
            values[i] = xyz[i * 3 + axis];
        values.sort();
        const at = (q) => values[Math.min(n - 1, Math.max(0, Math.round(q * (n - 1))))];
        min[axis] = n < 20 ? values[0] : at(share);
        max[axis] = n < 20 ? values[n - 1] : at(1 - share);
    }
    return { min, max };
}
