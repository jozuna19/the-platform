/* Browser chrome that follows the theme: the address-bar / task-switcher colour, and the iOS status bar.
 * In Light mode a black-translucent status bar would draw a white clock and battery over #f4f6fa, so
 * Light uses the default (dark text) style. The inline script in index.html applies the same values
 * before first paint when Light was saved; keep the two in step (a test checks they match). */
export type ThemeName = "dark" | "light";

export const THEME_META: Record<ThemeName, { themeColor: string; statusBar: string }> = {
  dark: { themeColor: "#05070C", statusBar: "black-translucent" },
  light: { themeColor: "#F4F6FA", statusBar: "default" },
};

interface MetaDoc { querySelectorAll(selector: string): ArrayLike<{ setAttribute(name: string, value: string): void }> }

export function applyThemeMeta(doc: MetaDoc, t: ThemeName) {
  const meta = THEME_META[t];
  for (const el of Array.from(doc.querySelectorAll('meta[name="theme-color"]'))) el.setAttribute("content", meta.themeColor);
  for (const el of Array.from(doc.querySelectorAll('meta[name="apple-mobile-web-app-status-bar-style"]'))) el.setAttribute("content", meta.statusBar);
}
