/**
 * The two items 背景 ▾ gained for a 3D background (2026-12-10), after the old ones, made as
 * 「背景を選択」 is: a file chooser. `want` goes with the upload (X-PS-Want) so a refusal names
 * what was wanted; what the file is, the hub tells by its bytes.
 */
import type { WordKey } from './words.js';

export interface Open3D { word: WordKey; want: 'splat' | 'usd'; accept: string; hint?: WordKey }

export const OPEN_3D: readonly Open3D[] = [
  { word: 'openSplat', want: 'splat', accept: '.ply,.spz', hint: 'splatHint' },
  { word: 'openUsd', want: 'usd', accept: '.usd,.usda,.usdc,.usdz' },
];

/**
 * The item for a 3DGS's collision mesh (2026-12-11): splat-transform's .collision.glb, shown only
 * while a 3DGS is the background. The pane reads it first (it is checked against the splats) and
 * sends it to the hub only once it was taken.
 */
export const OPEN_COLLISION = { word: 'openSplatCollision', accept: '.glb', hint: 'collisionHint' } as const satisfies { word: WordKey; accept: string; hint: WordKey };

/** What is said of the stage's answer to a collision mesh (stage.setBackgroundCollision). */
export function collisionWord(answer: { triangles: number } | 'not-glb' | 'mismatch' | null): { key: WordKey; vars?: Record<string, string> } {
  if (answer === null) return { key: 'collisionNeedsSplat' };
  if (answer === 'not-glb') return { key: 'notCollisionMesh' };
  if (answer === 'mismatch') return { key: 'collisionMismatch' };
  return { key: 'collisionOpened', vars: { n: String(answer.triangles) } };
}
