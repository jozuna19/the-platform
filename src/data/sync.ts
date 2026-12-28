/* The merge rules live in /sync.js, shared with the classic app so the two can't drift. */
import "../../sync.js";
import type { Doc } from "./types";

export interface SyncApi {
  normalize(d: unknown): Doc;
  isDoc(x: unknown): boolean;
  isBackup(x: unknown): boolean;
  stamp(db: Doc): number;
  forget(db: Doc, path: string, list: unknown[], i: number): void;
  same(a: unknown, b: unknown): boolean;
  reconcile(base: Doc | null, local: Doc, remote: unknown, boot: Doc | null): { doc: Doc; push: boolean };
  importBackup(current: Doc, file: unknown): Doc;
  /* the merge key of a record in the list at `path` (null for a path that isn't merged record by record) */
  keyOf(path: string, record: unknown): string | null;
}

export const Sync = (globalThis as unknown as { PlatformSync: SyncApi }).PlatformSync;
