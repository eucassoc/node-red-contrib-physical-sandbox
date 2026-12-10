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
