// @vitest-environment happy-dom
// PR 4: the marathon card and the plate line as they render, plus their contrast and phone layout.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, test } from "vitest";
import { store, today } from "../src/data/app";
import type { Activity } from "../src/data/types";
import { MarathonCard } from "../src/views/Run";
import { PlateLine } from "../src/views/Train";

const host = () => document.body.appendChild(document.createElement("div"));
afterEach(() => { document.body.innerHTML = ""; });

const act1 = (date: string, mi: number, elevFt: number): Activity =>
  ({ id: Math.floor(Math.random() * 1e9), name: "Run", type: "Run", date, mi, min: mi * 9, paceSec: 540, elevFt });

describe("marathon card", () => {
  test("empty: title, countdown and the empty note; no stats", () => {
    act(() => { today.set("2026-12-28"); store.setStrava({ acts: [], fetchedAt: 1, connected: true, athlete: null }); });
    const el = host();
    act(() => render(h(MarathonCard, {}), el));
    expect(el.querySelector(".eyebrow")!.textContent).toBe("Publix Atlanta Marathon");
    expect(el.querySelector(".mara-count .bignum")!.textContent).toBe("69");
    expect(el.textContent).toContain("days to go");
    expect(el.textContent).toContain("9 wk 6 d");
    expect(el.textContent).toContain("build week 1 of 10");
    expect(el.querySelector(".mara-empty")).toBeTruthy();
    expect(el.querySelector(".mara-stats")).toBeNull();
    act(() => render(null, el));
  });
  test("with runs: this week, longest, hills compared to race grade, and a live update on a new sync", () => {
    act(() => { today.set("2027-01-13"); store.setStrava({ acts: [act1("2027-01-11", 5, 150), act1("2027-01-09", 12, 360)], fetchedAt: 1, connected: true, athlete: null }); });
    const el = host();
    act(() => render(h(MarathonCard, {}), el));
    const stats = [...el.querySelectorAll(".mara-stats > div")].map((d) => d.textContent);
    expect(stats[0]).toContain("5.0 mi");
    expect(stats[1]).toContain("12.0 mi");
    expect(stats[2]).toContain("30 ft/mi");
    const verdict = el.querySelector(".mara-hills b")!;
    expect(verdict.getAttribute("data-tone")).toBe("low");
    expect(verdict.textContent).toMatch(/^Below race-day grade/);
    act(() => store.setStrava({ acts: [act1("2027-01-12", 8, 640), act1("2027-01-11", 5, 150)], fetchedAt: 2, connected: true, athlete: null }));
    expect(el.querySelector(".mara-stats > div")!.textContent).toContain("13.0 mi");
    expect(el.querySelector(".mara-hills b")!.getAttribute("data-tone")).toBe("ok");
    act(() => render(null, el));
  });
  test("before the build: 'build starts' names the real build start (Dec 28), not the stats window's start", () => {
    act(() => { today.set("2026-12-20"); store.setStrava({ acts: [act1("2026-12-14", 6, 200)], fetchedAt: 1, connected: true, athlete: null }); });
    const el = host();
    act(() => render(h(MarathonCard, {}), el));
    expect(el.querySelector(".mara-count small")!.textContent).toContain("build starts Dec 28");
    expect(el.textContent).not.toContain("Oct 12");
    expect(el.querySelector(".mara-stats > div:nth-child(2)")!.textContent).toContain("last 10 wk");
    act(() => render(null, el));
  });
  test("race day and after", () => {
    act(() => { today.set("2027-03-07"); store.setStrava({ acts: [], fetchedAt: 1, connected: true, athlete: null }); });
    const el = host();
    act(() => render(h(MarathonCard, {}), el));
    expect(el.textContent).toContain("Race day. Go get it.");
    act(() => today.set("2027-03-09"));
    expect(el.textContent).toContain("Race day was 2 days ago");
    act(() => render(null, el));
  });
});

describe("plate line", () => {
  test("shows the per-side breakdown and follows the weight", () => {
    const el = host();
    act(() => render(h(PlateLine, { wt: 275 }), el));
    expect(el.textContent).toBe("2×45 + 25 per side · 45 lb bar");
    act(() => render(h(PlateLine, { wt: 135 }), el));
    expect(el.textContent).toBe("45 per side · 45 lb bar");
    act(() => render(h(PlateLine, { wt: 45 }), el));
    expect(el.textContent).toBe("Empty bar");
    act(() => render(h(PlateLine, { wt: 30 }), el));
    expect(el.textContent).toBe("Under the 45 lb bar");
    act(() => render(h(PlateLine, { wt: 137.5 }), el));
    expect(el.textContent).toContain("try 135 or 140 lb");
    expect(el.querySelector(".plates")!.getAttribute("aria-live")).toBe("polite");
    act(() => render(null, el));
  });
});

/* ---------- styles: AA contrast in both themes and no overflow at 375px ---------- */
const CSS = readFileSync(resolve(__dirname, "..", "src/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(",").map((s) => s.trim()), body: m[2] }));
const rule = (selector: string) => {
  const r = rules.find((x) => x.selectors.includes(selector));
  if (!r) throw new Error("no rule for " + selector);
  return r.body;
};
const colorIn = (selector: string) => rule(selector).match(/(?:^|[;\s])color:\s*([^;]+);/)?.[1].trim();
type RGB = [number, number, number];
function vars(selector: string) {
  const out: Record<string, string> = {};
  for (const m of rule(selector).matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const DARK = vars(":root"), LIGHT = { ...DARK, ...vars(':root[data-theme="light"]') };
function rgba(v: string, theme: Record<string, string>): [number, number, number, number] {
  const ref = v.match(/^var\(--([\w-]+)\)$/);
  if (ref) return rgba(theme[ref[1]], theme);
  const hex = v.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1) as [number, number, number, number];
  const m = v.match(/^rgba?\(([^)]+)\)$/)!;
  const [r, g, b, a = "1"] = m[1].split(",").map((x) => x.trim());
  return [+r, +g, +b, +a];
}
const over = ([r, g, b, a]: number[], [br, bg, bb]: RGB): RGB => [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)];
const lum = ([r, g, b]: RGB) => {
  const lin = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const contrast = (a: RGB, b: RGB) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

describe("PR 4 styles use the tested text tokens", () => {
  test.each([
    [".mara-hills b[data-tone=\"ok\"]", "var(--emerald)"], [".mara-hills b[data-tone=\"low\"]", "var(--warn)"],
    [".mara-count .bignum", "var(--ember)"], [".plates", "var(--muted)"], [".plates b", "var(--text)"],
  ])("%s is %s", (selector, token) => {
    expect(colorIn(selector)).toBe(token);
  });
});
for (const [name, theme] of Object.entries({ dark: DARK, light: LIGHT })) {
  describe(name + " theme: PR 4 text meets WCAG AA (4.5:1)", () => {
    const solid = (t: string): RGB => rgba("var(--" + t + ")", theme).slice(0, 3) as RGB;
    const surface = solid("surface"), tile = over(rgba("var(--fill)", theme), surface);
    test.each([
      ["countdown number", "ember", surface], ["countdown detail", "muted", surface], ["hills verdict at grade", "emerald", surface],
      ["hills verdict below grade", "warn", surface], ["hills note", "muted", surface], ["stat label on its tile", "muted", tile],
      ["stat value on its tile", "text", tile], ["stat detail on its tile", "muted", tile], ["plate line", "muted", surface], ["plate count", "text", surface],
    ] as [string, string, RGB][])("%s", (_label, token, ground) => {
      expect(contrast(solid(token), ground)).toBeGreaterThanOrEqual(4.5);
    });
  });
}

describe("phone layout (375px)", () => {
  const px = (body: string, prop: string) => { const m = body.match(new RegExp(`(?:^|[;\\s])${prop}:\\s*([\\d.]+)px`)); return m ? +m[1] : null; };
  test("the stats grid shrinks its columns instead of overflowing", () => {
    expect(rule(".mara-stats")).toMatch(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    expect(rule(".mara-stats > div")).toMatch(/min-width:\s*0/);
    expect(rule(".mara-count > div")).toMatch(/min-width:\s*0/);
  });
  test("long text wraps rather than pushing the card wider", () => {
    for (const sel of [".mara-stats .eyebrow", ".mara-stats small", ".mara-hills", ".mara-count small", ".plates"]) expect(rule(sel), sel).toMatch(/overflow-wrap:\s*anywhere/);
  });
  test("the widest stat value fits its column at 375px", () => {
    // 375 viewport − 2×14 page padding − 2×16 card padding − 2 border = 313; three columns with two 8px gaps, 8px tile padding a side
    const col = (313 - 2 * 8) / 3 - 2 * (px(rule(".mara-stats > div"), "padding") ?? 0);
    const valuePx = px(rule(".mara-stats b"), "font-size")!;
    const widest = "999.9 mi".length; // monospace: about 0.6em a character
    expect(widest * valuePx * 0.6).toBeLessThanOrEqual(col);
    expect("53 ft/mi".length * valuePx * 0.6).toBeLessThanOrEqual(col);
  });
  test("no new text under 11px", () => {
    for (const sel of [".mara-stats .eyebrow", ".mara-stats b", ".mara-stats small", ".mara-count b", ".mara-count small", ".plates"]) {
      expect(px(rule(sel), "font-size"), sel).toBeGreaterThanOrEqual(11);
    }
  });
});
