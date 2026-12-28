// Shared by the PR 3 tests: an offline store over in-memory storage, and a few document builders.
import { createStore, type Store } from "../src/data/store";
import { Sync } from "../src/data/sync";
import type { Doc, Food } from "../src/data/types";

export const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
export const doc = (extra: Partial<Doc> | Record<string, unknown> = {}): Doc => Sync.normalize(clone(extra));

export function localStore(initial: Partial<Doc> | Record<string, unknown> = {}): Store {
  const data = new Map<string, string>([["platform.v2", JSON.stringify(doc(initial))]]);
  return createStore({
    storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) },
    fetch: (async () => { throw new Error("offline"); }) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
}

export const food = (name: string, meal: Food["meal"], extra: Partial<Food> = {}): Food =>
  ({ name, amt: "1 serving", cal: 200, protein: 20, carbs: 10, fat: 5, fiber: 0, meal, src: "test", ts: 1_700_000_000_000, ...extra });
