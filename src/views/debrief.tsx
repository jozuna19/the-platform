/* Rocky's post-run breakdown, cached per activity for the life of the page. */
import { useEffect } from "preact/hooks";
import { store } from "../data/app";
import { atom, useAtom } from "../ui/atom";
import { Skeleton } from "../ui/kit";

type Debrief = { headline: string; bullets?: string[]; next?: string } | "loading" | "error";
const debriefs = atom<Record<number, Debrief>>({});
const put = (id: number, d: Debrief) => debriefs.set({ ...debriefs.get(), [id]: d });

async function load(id: number) {
  if (debriefs.get()[id] || !store.connected()) return;
  put(id, "loading");
  const j = await store.api("/ai/debrief", { id, force: false });
  put(id, j?.headline ? j : "error");
}

export function DebriefText({ id }: { id: number }) {
  const d = useAtom(debriefs)[id];
  useEffect(() => void load(id), [id]);
  if (!d || d === "loading") return <><Skeleton h={14} w="60%" /><Skeleton h={50} /></>;
  if (d === "error") return <p class="empty">Couldn't write the breakdown right now.</p>;
  return (
    <>
      <p class="card-lead">{d.headline}</p>
      <ul class="bullets">{(d.bullets || []).map((b) => <li key={b}>{b}</li>)}</ul>
      {d.next && <p class="small muted">Next: {d.next}</p>}
    </>
  );
}
