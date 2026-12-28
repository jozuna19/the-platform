import { useEffect, useState } from "preact/hooks";

export interface Atom<T> { get(): T; set(v: T): void; subscribe(fn: () => void): () => void }

export function atom<T>(initial: T): Atom<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(v) {
      if (Object.is(v, value)) return;
      value = v;
      listeners.forEach((fn) => fn());
    },
    subscribe(fn) { listeners.add(fn); return () => void listeners.delete(fn); },
  };
}

export function useAtom<T>(a: Atom<T>): T {
  const [, bump] = useState(0);
  const seen = a.get();
  useEffect(() => {
    const off = a.subscribe(() => bump((n) => n + 1));
    if (!Object.is(a.get(), seen)) bump((n) => n + 1);
    return off;
  }, [a]);
  return a.get();
}
