/* The merge rules live in /sync.js, shared with the classic app so the two can't drift. */
import "../../sync.js";
import type { Doc, SplitEntry, TrainingDay } from "./types";

export interface SyncApi {
  /* the split and programs every document starts with, and what a lift day's id may look like */
  DEFAULT_SPLIT: Record<number, SplitEntry>;
  DEFAULT_PROGRAMS: Record<string, TrainingDay>;
  LIFT_ID: RegExp;
  /* an exercise's one name, lower case: "Squat" and "Back Squat" are the same lift */
  liftName(name: string): string;
  normalize(d: unknown): Doc;
  isDoc(x: unknown): boolean;
  isBackup(x: unknown): boolean;
  stamp(db: Doc): number;
  forget(db: Doc, path: string, list: unknown[], i: number): void;
  /* with the forget of a set without an id: a checkmark of its card went with it, so a merge can count it */
  tookOff(db: Doc, set: unknown): void;
  /* undoes a forget: puts the record back at place i, clears its tombstones and stamps it later than any copy of
   * them, so the delete can't win on another device. False when it is already back. */
  restore(db: Doc, path: string, list: unknown[], i: number, record: unknown): boolean;
  same(a: unknown, b: unknown): boolean;
  reconcile(base: Doc | null, local: Doc, remote: unknown, boot: Doc | null): { doc: Doc; push: boolean };
  importBackup(current: Doc, file: unknown): Doc;
  /* the merge key of a record in the list at `path` (null for a path that isn't merged record by record) */
  keyOf(path: string, record: unknown): string | null;
  /* the stable id of the food at list[i]: its own, or one derived the same way on every device for a legacy entry */
  foodId(list: unknown[], i: number): string;
  /* when the id-bearing food or set at list[i] is edited to `next` (or deleted, no `next`) in a way that changes
   * the values an older build keys it by: tombstones that key, so an older build drops the version it holds.
   * True if it wrote one. */
  retireLegacyKey(db: Doc, path: string, list: unknown[], i: number, next?: unknown): boolean;
}

export const Sync = (globalThis as unknown as { PlatformSync: SyncApi }).PlatformSync;
