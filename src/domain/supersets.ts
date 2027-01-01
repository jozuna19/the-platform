/* Supersets: exercises of one day's workout that belong together. Each exercise carries its group's id, so the
 * grouping syncs with the exercise and nothing else about the workout or its sets changes. */
import type { Doc, Exercise } from "../data/types";
import type { Store } from "../data/store";
import { materialize, sessionFor } from "./training";

const named = (list: Exercise[], name: string) => list.find((x) => x.name.toLowerCase() === name.toLowerCase());
const members = (list: Exercise[], id: string | null | undefined) => (id ? list.filter((x) => x.superset === id) : []);

/* the names grouped with an exercise, itself included; empty when it is on its own */
export function supersetOf(db: Doc, k: string, name: string): string[] {
  const list = sessionFor(db, k).exercises, group = members(list, named(list, name)?.superset);
  return group.length > 1 ? group.map((x) => x.name) : [];
}

export interface Block { label?: string; exercises: Exercise[] }
/* The workout in the order it is drawn: a superset sits where its first exercise is, as one block labelled A, B, C.
 * A group left with one exercise (the other was removed, or moved to another group on another device) is none. */
export function trainBlocks(list: Exercise[]): Block[] {
  const out: Block[] = [], seen = new Set<string>();
  for (const x of list) {
    const group = members(list, x.superset);
    if (group.length < 2) { out.push({ exercises: [x] }); continue; }
    if (seen.has(x.superset!)) continue;
    seen.add(x.superset!);
    out.push({ label: String.fromCharCode(64 + ((seen.size - 1) % 26) + 1), exercises: group });
  }
  return out;
}

/* Puts `other` in a superset with `name`, or takes it out when it is in there already. */
export function toggleSuperset(store: Store, k: string, name: string, other: string) {
  const list = materialize(store, k).exercises, a = named(list, name), b = named(list, other);
  if (!a || !b || a === b) return;
  const at = store.stamp();
  const put = (x: Exercise, id: string | null) => { x.superset = id; x.supersetTs = at; };
  const left = b.superset;
  if (left && left === a.superset) put(b, null);
  else {
    if (members(list, a.superset).length < 2) put(a, "g" + at.toString(36) + Math.random().toString(36).slice(2, 6));
    put(b, a.superset!);
  }
  const rest = members(list, left); // the group b left: one exercise isn't a superset
  if (rest.length === 1) put(rest[0], null);
  store.save();
}

/* takes every exercise out of the superset `name` is in */
export function clearSuperset(store: Store, k: string, name: string) {
  const list = materialize(store, k).exercises, group = members(list, named(list, name)?.superset), at = store.stamp();
  if (!group.length) return;
  for (const x of group) { x.superset = null; x.supersetTs = at; }
  store.save();
}
