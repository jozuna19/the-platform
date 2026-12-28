// @vitest-environment happy-dom
// PR 2: iPhone layout and ergonomics: touch targets, label sizes, matte cards, rest-timer clearance,
// safe areas, theme-aware browser chrome, the collapsible muscle map, and the Today order.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { describe, expect, test, vi } from "vitest";
import { applyThemeMeta, THEME_META } from "../src/ui/themeMeta";
import { mapStartsOpen } from "../src/ui/BodyModel";

/* happy-dom swaps in its own URL class, so files are found by path */
const src = (p: string) => resolve(__dirname, "..", p);
const CSS = readFileSync(src("src/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(",").map((s) => s.trim()), body: m[2] }));
function rule(selector: string) {
  const r = rules.find((x) => x.selectors.includes(selector));
  if (!r) throw new Error("no rule for " + selector);
  return r.body;
}
const px = (body: string, prop: string) => {
  const m = body.match(new RegExp(`(?:^|[;\\s])${prop}:\\s*([\\d.]+)px`));
  return m ? +m[1] : null;
};

describe("44px touch targets", () => {
  test.each([
    [".iconbtn", "width"], [".iconbtn", "height"],
    [".iconbtn.sm", "width"], [".iconbtn.sm", "height"], // week arrows and delete X
    [".chip", "min-height"], [".muscle-chip", "min-height"], [".week-title", "min-height"],
    [".link", "min-height"], [".link", "min-width"], [".segmented button", "min-height"], [".rest button", "min-height"],
    [".stepper > button", "width"], [".foodrow select", "min-height"], [".foodrow .btn", "min-height"],
    [".btn", "min-height"], [".check", "min-height"], [".planweek button", "min-height"], [".howto summary", "min-height"],
    [".habit", "min-height"], [".gap-pick", "min-height"], [".food-open", "min-height"], // PR 3: Daily Stack toggles, protein-gap picks, tap-to-edit food rows
  ])("%s %s", (selector, prop) => {
    expect(px(rule(selector), prop)).toBeGreaterThanOrEqual(44);
  });
});

describe("short text links (\"add\", \"edit\", \"new\") are 44px wide as well as tall", () => {
  test("the link box can take a min-width (not plain inline) and centres its text", () => {
    const body = rule(".link");
    expect(body).toMatch(/(?:^|[;\s])display:\s*inline-flex/);
    expect(body).toMatch(/justify-content:\s*center/);
  });
  test("in a card header it keeps the 44px box but no extra header height, and the text stays right-aligned", () => {
    const body = rule(".card-head .link");
    expect(body).toMatch(/margin:\s*-13px 0;/);
    expect(body).toMatch(/justify-content:\s*flex-end/);
    expect(body).not.toMatch(/min-width:\s*(?!4[4-9]|[5-9]\d)/); // nothing shrinks it back below 44px
  });
  test("no other rule overrides a link's size below 44px", () => {
    const shrink = rules.filter((r) => r.selectors.some((s) => /\.link\b/.test(s)))
      .flatMap((r) => ["min-width", "min-height", "width", "height"].map((p) => [r.selectors.join(", "), p, px(r.body, p)] as const))
      .filter(([, , v]) => v !== null && v < 44);
    expect(shrink).toEqual([]);
  });
});

describe("readable labels", () => {
  test("no text is set below 11px (charts excepted: their SVG scales with the card)", () => {
    const tiny = rules.flatMap((r) => {
      const size = px(r.body, "font-size") ?? +(r.body.match(/font:\s*\d+\s+([\d.]+)px/)?.[1] ?? NaN);
      return size < 11 && !r.selectors.every((s) => s.startsWith(".chart")) ? [r.selectors.join(", ") + " " + size] : [];
    });
    expect(tiny).toEqual([]);
  });
  test.each([".day-l", ".day-k", ".wkbars small", ".stepper span", ".targets span", ".countdown-n small"])("%s is at least 11px", (selector) => {
    expect(px(rule(selector), "font-size")).toBeGreaterThanOrEqual(11);
  });
  test("form fields are 16px or larger, so iOS Safari never zooms into them", () => {
    const small = rules.filter((r) => r.selectors.some((s) => /(^|\s|>)(input|select|textarea)\b/.test(s)))
      .map((r) => [r.selectors.join(", "), px(r.body, "font-size")] as const)
      .filter(([, size]) => size !== null && size < 16);
    expect(small).toEqual([]);
  });
});

describe("smooth scrolling surfaces", () => {
  test.each([".card", ".exercise", ".day", ".race"])("%s is matte: an opaque surface and no backdrop blur", (selector) => {
    const body = rule(selector);
    expect(body).not.toMatch(/backdrop-filter/);
    expect(body).toMatch(/background:\s*var\(--surface\)/);
  });
  test("the card surface is opaque in both themes", () => {
    for (const m of CSS.matchAll(/--surface:\s*([^;]+);/g)) expect(m[1].trim()).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe("floating bits and safe areas", () => {
  test("the rest timer floats above the dock and the home indicator", () => {
    const body = rule(".rest");
    expect(body).toMatch(/bottom:\s*calc\([^;]*var\(--dock-h\)[^;]*env\(safe-area-inset-bottom\)\)/);
  });
  test("while it shows, the page gets enough extra bottom room to scroll content clear of it", () => {
    const pad = rule(":root[data-rest] #app");
    expect(pad).toMatch(/padding-bottom:\s*calc\([^;]*var\(--rest-h\)[^;]*env\(safe-area-inset-bottom\)\)/);
    expect(rule(":root[data-rest]")).toMatch(/scroll-padding-bottom/);
  });
  test("the update banner clears the notch / Dynamic Island", () => {
    const body = rule(".updatebar");
    expect(body).toMatch(/top:\s*calc\(8px \+ env\(safe-area-inset-top\)\)/);
    expect(body).toMatch(/margin-top:\s*calc\(8px \+ env\(safe-area-inset-top\)\)/);
  });
  test("the toast and the header already respect the top safe area", () => {
    expect(rule(".toast")).toMatch(/env\(safe-area-inset-top\)/);
    expect(rule(".topbar")).toMatch(/env\(safe-area-inset-top\)/);
  });
  test("sheets can be dragged by their header", () => {
    expect(rule(".sheet-head")).toMatch(/touch-action:\s*none/);
    expect(rule(".sheet-grab")).toBeTruthy();
  });
});

describe("theme-aware browser chrome", () => {
  function head() {
    document.head.innerHTML = `<meta name="theme-color" content="#05070C"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">`;
    const get = (name: string) => document.querySelector(`meta[name="${name}"]`)!.getAttribute("content");
    return { color: () => get("theme-color"), bar: () => get("apple-mobile-web-app-status-bar-style") };
  }
  test("Light gets a light address bar and dark status-bar text; Dark goes back", () => {
    const m = head();
    applyThemeMeta(document, "light");
    expect(m.color()).toBe("#F4F6FA");
    expect(m.bar()).toBe("default");
    applyThemeMeta(document, "dark");
    expect(m.color()).toBe("#05070C");
    expect(m.bar()).toBe("black-translucent");
  });
  test("the Light theme colour matches the Light page background", () => {
    const light = CSS.match(/:root\[data-theme="light"\]\s*\{[^}]*--bg:\s*(#[0-9a-f]{6})/i)![1];
    expect(THEME_META.light.themeColor.toLowerCase()).toBe(light.toLowerCase());
  });
  test("toggling the theme updates the meta tags live", async () => {
    const m = head();
    localStorage.removeItem("platform.theme");
    const app = await import("../src/data/app");
    app.boot();
    expect(m.bar()).toBe("black-translucent");
    app.toggleTheme();
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(m.color()).toBe(THEME_META.light.themeColor);
    expect(m.bar()).toBe("default");
    expect(localStorage.getItem("platform.theme")).toBe("light");
    app.toggleTheme();
    expect(m.bar()).toBe("black-translucent");
  });
});

describe("collapsible muscle map", () => {
  test("Train starts folded on phones, open on wide screens; an explicit choice wins either way", () => {
    expect(mapStartsOpen(null, true, true)).toBe(false);
    expect(mapStartsOpen(null, false, true)).toBe(true);
    expect(mapStartsOpen("open", true, true)).toBe(true);
    expect(mapStartsOpen("closed", false, true)).toBe(false);
    expect(mapStartsOpen(null, true, false)).toBe(true); // Today: open unless folded by hand
    expect(mapStartsOpen("garbage", true, true)).toBe(false);
  });

  test("folded, it keeps the muscle chips and legend but drops the canvas; legend lists recovering separately", async () => {
    const { BodyModel } = await import("../src/ui/BodyModel");
    const root = document.createElement("div");
    document.body.appendChild(root);
    const highlight = { primary: ["quads" as const], secondary: ["core" as const], recovering: ["lats" as const] };
    await act(() => render(h(BodyModel, { highlight, day: "2026-12-28", collapsed: true }), root));
    expect(root.querySelector(".body-stage")).toBeNull();
    expect(root.querySelector(".view-presets")).toBeNull();
    expect([...root.querySelectorAll(".muscle-chip")].map((c) => [c.textContent, c.getAttribute("data-tone")])).toEqual([
      ["Quads", "primary"], ["Core", "secondary"], ["Back & lats", "recovering"],
    ]);
    const legend = [...root.querySelectorAll(".legend span")].map((s) => s.textContent);
    expect(legend).toContain("recovering");
    expect(legend).toContain("secondary");
    expect(legend.join()).not.toContain("secondary / recovering");
    render(null, root);
  });

  test("open, it shows Front / Back / Side presets, and a clean message where WebGL is missing", async () => {
    const { BodyModel } = await import("../src/ui/BodyModel");
    const root = document.createElement("div");
    document.body.appendChild(root);
    await act(() => render(h(BodyModel, { highlight: { primary: [], secondary: [] }, day: "2026-12-28" }), root));
    const presets = [...root.querySelectorAll(".view-presets button")];
    expect(presets.map((b) => b.textContent)).toEqual(["Front", "Back", "Side"]);
    expect(presets[0].getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector(".body-stage")).toBeTruthy();
    // happy-dom has no WebGL: the scene can't start and the fallback says so. The scene is a lazy import of
    // three.js, which can take well over a second on a cold CI runner, so wait for the result, not a fixed time.
    await vi.waitFor(async () => {
      await act(async () => {}); // flush the state update and re-render
      expect(root.querySelector(".body-fallback")?.textContent).toMatch(/isn't available/);
    }, { timeout: 15_000, interval: 25 });
    expect(root.querySelector(".view-presets")).toBeNull();
    expect(root.querySelector(".muscle-chips")).toBeTruthy();
    render(null, root);
  }, 20_000);

  test("Train wires the fold toggle with aria-expanded / aria-controls", () => {
    const train = readFileSync(src("src/views/Train.tsx"), "utf8");
    expect(train).toMatch(/useMapOpen\("train", true\)/);
    expect(train).toMatch(/<MapToggle open=\{mapOpen\}[^>]*controls="train-map"/);
    expect(train).toMatch(/collapsed=\{!mapOpen\} id="train-map"/);
    const kit = readFileSync(src("src/ui/BodyModel.tsx"), "utf8");
    expect(kit).toMatch(/aria-expanded=\{open\} aria-controls=\{controls\}/);
  });
});

describe("Today on a phone", () => {
  test("today's session comes before the telemetry hero, and the hero rings are compact", () => {
    const today = readFileSync(src("src/views/Today.tsx"), "utf8");
    const order = ["<WeekStrip />", "<Countdown", "<Sessions", "<OrbitHud", "Cloud sync is off"].map((s) => today.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(rule(".hud-rings")).toMatch(/height:\s*clamp\(\d+px,\s*[\d.]+vw,\s*264px\)/);
    // at 430px wide the rings are well under the old fixed 264px
    const [, lo, vw] = rule(".hud-rings").match(/clamp\((\d+)px,\s*([\d.]+)vw/)!.map(Number);
    expect(Math.max(lo, (430 * vw) / 100)).toBeLessThanOrEqual(190);
  });
});
