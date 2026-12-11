/**
 * A 3D background (a 3DGS or a USD) as the stage holds it: its content in the file's own
 * coordinates, hung by the stage under a holder that carries the file → site matrix (.frame.json).
 * Only splat-background.ts knows Spark, and only usd-background.ts knows three's USD loader.
 */
export type Background3DKind = 'splat' | 'usd';

export interface Background3D {
  /** The content, in the file's own coordinates. */
  readonly group: any;
  /** Settles once the content is there to draw (rejects when the file cannot be read). */
  readonly ready: Promise<void>;
  /**
   * Where `raycaster` meets the content, in world coordinates (the stage turns it into the file's),
   * or null when it meets nothing. Asked only after the content was drawn once (Spark needs that).
   */
  pointAt(raycaster: any): { x: number; y: number; z: number } | null;
  /** The content's box in the file's own coordinates, or null when not known yet. */
  bounds(): any | null;
  /**
   * The shapes a robot can hit (pscom/solids.js), a USD's meshes; a 3DGS's only once its collision
   * mesh is there (it has no faces of its own).
   * `tend` builds a few of them a frame.
   */
  readonly shapes?: { solidOf(size: unknown, pose: { at: any; forward: any }): string | null; tend(budgetMs?: number): void };
  /** Its holder's matrix changed (a new frame): the shapes stand where it now stands, not built again. */
  standAgain?(): void;
  /**
   * The surface a robot could be put on where `raycaster` meets the content (a USD's; 2026-12-11):
   * the point in the world at the surface's height, whether it is level (a table top, the floor),
   * whether a footprint of `radiusM` fits on it, and what to draw over it (world coordinates).
   * Null when the ray meets nothing of it.
   */
  surfaceAt?(raycaster: any, radiusM: number | null): { point: { x: number; y: number; z: number }; level: boolean; fits: boolean; overlay: any | null } | null;
  /**
   * A 3DGS's collision mesh (splat-transform's .collision.glb, splat-collision.ts) taken: from then
   * on it has `shapes` and `surfaceAt`. Rejects 'not-glb', or 'mismatch' for one made from another 3DGS.
   */
  useCollision?(bytes: Uint8Array): Promise<{ triangles: number }>;
  dispose(): void;
}

/** What makes a 3D background from a file's bytes (the stage's default reads it; tests give a fake). */
export type MakeBackground3D = (kind: Background3DKind, args: { renderer: any; scene: any; bytes: Uint8Array; fileName: string }) => Background3D;
