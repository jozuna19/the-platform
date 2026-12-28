// PR 2: WCAG AA contrast in both themes, measured from the colours in src/styles.css itself.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const CSS = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

/* the declarations of the rule whose selector list is exactly `selector` */
export function rule(selector: string): string {
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m; (m = re.exec(CSS)); ) {
    if (m[1].split(",").map((s) => s.trim()).includes(selector)) return m[2];
  }
  throw new Error("no rule for " + selector);
}
function vars(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of rule(selector).matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const DARK = vars(":root");
const LIGHT = { ...DARK, ...vars(':root[data-theme="light"]') };
const THEMES = { dark: DARK, light: LIGHT };

function parse(value: string, theme: Record<string, string>): RGBA {
  const v = value.trim();
  const ref = v.match(/^var\(--([\w-]+)\)$/);
  if (ref) return parse(theme[ref[1]], theme);
  if (v === "#fff") return [255, 255, 255, 1];
  const hex = v.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1) as RGBA;
  const rgba = v.match(/^rgba?\(([^)]+)\)$/);
  if (rgba) { const [r, g, b, a = "1"] = rgba[1].split(",").map((x) => x.trim()); return [+r, +g, +b, +a]; }
  throw new Error("can't parse colour " + value);
}
const over = ([r, g, b, a]: RGBA, [br, bg, bb]: RGB): RGB => [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)];
/* color-mix(in srgb, X p%, transparent) is X at p% opacity */
const tint = (c: RGBA, pct: number, base: RGB): RGB => over([c[0], c[1], c[2], pct / 100], base);

function luminance([r, g, b]: RGB) {
  const lin = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
export function contrast(a: RGB, b: RGB) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/* the tint percentage a rule mixes `token` at */
function mixPct(selector: string, token: string): number {
  const m = rule(selector).match(new RegExp(`color-mix\\(in srgb, var\\(--${token}\\) (\\d+)%`));
  if (!m) throw new Error(selector + " has no color-mix of --" + token);
  return +m[1];
}

describe("contrast helpers", () => {
  test("match the WCAG reference values", () => {
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrast([255, 255, 255], [255, 255, 255])).toBeCloseTo(1, 5);
    // the QA measurements this PR fixes
    expect(contrast([232, 70, 26], [244, 246, 250])).toBeCloseTo(3.65, 1);
    expect(contrast([2, 132, 199], [252, 252, 254])).toBeCloseTo(4.01, 1);
  });
  test("read the themes out of styles.css", () => {
    expect(DARK.bg).toBe("#05070c");
    expect(LIGHT.bg).toBe("#f4f6fa");
    expect(LIGHT.surface).toBeTruthy();
    expect(DARK.surface).toBeTruthy();
  });
});

const TEXT_TOKENS = ["text", "muted", "ember", "cyan", "emerald", "warn", "danger", "recover"];

for (const [name, theme] of Object.entries(THEMES)) {
  describe(name + " theme meets WCAG AA (4.5:1 for text)", () => {
    const c = (token: string) => parse("var(--" + token + ")", theme);
    const solid = (token: string): RGB => { const [r, g, b] = c(token); return [r, g, b]; };
    const bg = solid("bg"), surface = solid("surface");
    const grounds: Record<string, RGB> = {
      page: bg, "page 2": solid("bg-2"), card: surface,
      "fill on card": over(c("fill"), surface), "fill on page": over(c("fill"), bg),
    };
    const pairs: [string, RGB, RGB][] = [];
    for (const token of TEXT_TOKENS) for (const [g, ground] of Object.entries(grounds)) pairs.push([`--${token} on ${g}`, solid(token), ground]);

    /* tinted controls, at the percentages the rules use */
    const chipBg = (sel: string, token: string) => tint(c(token), mixPct(sel, token), surface);
    pairs.push(["primary muscle chip", solid("ember"), chipBg(".muscle-chip", "ember")]);
    pairs.push(["secondary muscle chip", solid("cyan"), chipBg('.muscle-chip[data-tone="secondary"]', "cyan")]);
    pairs.push(["recovering muscle chip", solid("recover"), chipBg('.muscle-chip[data-tone="recovering"]', "recover")]);
    pairs.push(["pressed chip", solid("cyan"), chipBg('.chip[aria-pressed="true"]', "cyan")]);
    pairs.push(["completed button", solid("emerald"), chipBg(".btn.done", "emerald")]);
    const pressedDay = tint(c("cyan"), mixPct('.day[aria-pressed="true"]', "cyan"), surface);
    for (const token of ["text", "muted", "ember", "cyan"]) pairs.push([`--${token} on the selected day`, solid(token), pressedDay]);
    /* filled buttons */
    pairs.push(["LOG SET (on-ember on ember)", solid("on-ember"), solid("ember")]);
    pairs.push(["primary button (bg on text)", bg, solid("text")]);
    pairs.push(["user chat bubble", solid("text"), chipBg('.msg[data-role="user"]', "cyan")]);

    test.each(pairs)("%s", (_label, fg, ground) => {
      expect(contrast(fg, ground)).toBeGreaterThanOrEqual(4.5);
    });
  });
}

/* PR 3: Daily Stack, protein gap, progression cues, priority volume and inline form errors. */
const colorIn = (selector: string) => rule(selector).match(/(?:^|[;\s])color:\s*([^;]+);/)?.[1].trim();
describe("PR 3 styles use the tested text tokens", () => {
  test.each([
    ['.cue[data-kind="progress"]', "var(--emerald)"], ['.cue[data-kind="build"]', "var(--cyan)"], ['.cue[data-kind="hold"]', "var(--warn)"],
    [".form-error", "var(--danger)"], [".meal-note", "var(--warn)"], [".pvol-over", "var(--warn)"], [".gap-pick small", "var(--muted)"],
    [".habit small", "var(--muted)"], [".tile small.mono", "var(--text)"], [".gap-left b", "var(--cyan)"],
  ])("%s is %s", (selector, token) => {
    expect(colorIn(selector)).toBe(token);
  });
});
for (const [name, theme] of Object.entries(THEMES)) {
  describe(name + " theme: PR 3 pairs meet WCAG AA", () => {
    const c = (token: string) => parse("var(--" + token + ")", theme);
    const solid = (token: string): RGB => { const [r, g, b] = c(token); return [r, g, b]; };
    const surface = solid("surface"), bg = solid("bg");
    const fillOnCard = over(c("fill"), surface);
    const sheet = over(c("glass-strong"), bg); // sheets are frosted glass over the page
    const habitOn = tint(c("emerald"), mixPct('.habit[aria-pressed="true"]', "emerald"), surface);
    const text: [string, RGB, RGB][] = [
      ["progression cue: progress", solid("emerald"), surface],
      ["progression cue: build reps", solid("cyan"), surface],
      ["progression cue: hold weight", solid("warn"), surface],
      ["progression cue detail", solid("muted"), surface],
      ["inline form error on a card", solid("danger"), surface],
      ["inline form error in a sheet", solid("danger"), sheet],
      ["muted label in a sheet", solid("muted"), sheet],
      ["meal-slot note", solid("warn"), surface],
      ["above-range note", solid("warn"), surface],
      ["protein gap grams", solid("cyan"), surface],
      ["protein gap pick", solid("text"), fillOnCard],
      ["protein gap pick detail", solid("muted"), fillOnCard],
      ["staple tile macros", solid("text"), fillOnCard],
      ["habit label", solid("text"), fillOnCard],
      ["habit detail", solid("muted"), fillOnCard],
      ["checked habit label", solid("text"), habitOn],
      ["checked habit detail", solid("muted"), habitOn],
    ];
    test.each(text)("%s (4.5:1)", (_label, fg, ground) => {
      expect(contrast(fg, ground)).toBeGreaterThanOrEqual(4.5);
    });
    /* WCAG 1.4.11: progress bars, ring segments and the habit check are graphics: 3:1 against what is next to them */
    const graphics: [string, RGB, RGB][] = [
      ["volume bar (below range) vs its track", solid("cyan"), fillOnCard],
      ["volume bar (in range) vs its track", solid("emerald"), fillOnCard],
      ["done ring segment vs the card", solid("emerald"), surface],
      ["habit check mark on its green box", surface, solid("emerald")],
      ["checked habit border vs the card", solid("emerald"), surface],
    ];
    test.each(graphics)("%s (3:1)", (_label, fg, ground) => {
      expect(contrast(fg, ground)).toBeGreaterThanOrEqual(3);
    });
  });
}

describe("light theme colours", () => {
  test("no longer use the measured failures", () => {
    expect(LIGHT.ember.toLowerCase()).not.toBe("#e8461a");
    expect(LIGHT.cyan.toLowerCase()).not.toBe("#0284c7");
    expect(LIGHT.emerald.toLowerCase()).not.toBe("#059669");
  });
  test("LOG SET uses the ember fill with on-ember text", () => {
    expect(rule(".log-set")).toMatch(/background:\s*var\(--ember\)/);
    expect(rule(".log-set")).toMatch(/color:\s*var\(--on-ember\)/);
  });
  test("recovering has its own colour, apart from primary and secondary", () => {
    for (const theme of Object.values(THEMES)) {
      const rec = parse("var(--recover)", theme);
      for (const other of ["ember", "cyan", "emerald"]) expect(parse("var(--" + other + ")", theme)).not.toEqual(rec);
    }
  });
});

/* Review fix: the "off" pillar (MOVE with no step data, a recovery day) used `opacity: 0.55` on the whole
 * button, which composited its labels to ~2.25:1 in Light mode. These pillars are still buttons, so the
 * disabled-control exception does not apply. */
describe("off pillars keep AA text", () => {
  const opacityOf = (body: string) => { const m = body.match(/(?:^|[;\s])opacity:\s*([\d.]+)/); return m ? +m[1] : 1; };
  const colorOf = (selector: string, fallback: string) => {
    try { return rule(selector).match(/(?:^|[;\s])color:\s*([^;]+);/)?.[1].trim() ?? fallback; } catch { return fallback; }
  };

  test("nothing on an off pillar is faded with opacity or a filter", () => {
    const re = /([^{}]+)\{([^{}]*)\}/g;
    for (let m; (m = re.exec(CSS)); ) {
      if (!m[1].includes(".pillar")) continue;
      expect(opacityOf(m[2]), m[1].trim()).toBe(1);
      expect(m[2], m[1].trim()).not.toMatch(/(?:^|[;\s])filter:/);
    }
  });

  for (const [name, theme] of Object.entries(THEMES)) {
    test(`${name}: every off-pillar label, composited the way it renders, is at least 4.5:1`, () => {
      const c = (v: string) => parse(v, theme);
      const surface = c("var(--surface)").slice(0, 3) as RGB;
      const bgValue = rule(".pillar[data-off]").match(/(?:^|[;\s])background:\s*([^;]+);/)?.[1].trim()
        ?? rule(".pillar").match(/(?:^|[;\s])background:\s*([^;]+);/)![1].trim();
      const own: RGB = bgValue === "transparent" ? surface : over(c(bgValue), surface);
      /* opacity on the button fades its background and its text towards the card behind it */
      const alpha = opacityOf(rule(".pillar[data-off]"));
      const fade = (x: RGB): RGB => over([x[0], x[1], x[2], alpha], surface);
      const ground = fade(own);
      const labels = {
        "eyebrow (MOVE)": colorOf(".eyebrow", "var(--text)"),
        "value": colorOf(".pillar[data-off] b", colorOf(".pillar b", "var(--text)")),
        "detail (no step data yet)": colorOf(".pillar small", "var(--text)"),
      };
      for (const [label, value] of Object.entries(labels)) {
        const fg = c(value);
        expect(fg[3], label + " is opaque").toBe(1);
        expect(contrast(fade(fg.slice(0, 3) as RGB), ground), label).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  test("only hidden, disabled or decorative things use partial opacity", () => {
    const allowed = ["button:disabled", ".chart .dot", ".toast", "from"];
    const re = /([^{}]+)\{([^{}]*)\}/g, offenders: string[] = [];
    for (let m; (m = re.exec(CSS)); ) {
      const o = opacityOf(m[2]);
      if (o < 1 && !m[1].split(",").map((s) => s.trim().replace(/^.*@keyframes\s+\S+\s*\{\s*/, "")).every((s) => allowed.includes(s))) offenders.push(m[1].trim() + " " + o);
    }
    expect(offenders).toEqual([]);
  });
});
