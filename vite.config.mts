import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";
import { readFileSync } from "node:fs";
import { APP_VERSION } from "./src/version.ts";
import { buildVersion, injectBuild, markRelease, precacheList } from "./src/build/swManifest.ts";

const file = (name: string) => readFileSync(new URL(name, import.meta.url));

/* Icons, the manifest and sw.js are shared with the classic app at the repo root. */
const COPIED = ["icon-180.png", "icon-512.png", "favicon.ico", "favicon.svg", "design-playbook.html"];

export const headLinks = (base: string) => [
  `<link rel="icon" href="${base}favicon.ico" sizes="32x32">`,
  `<link rel="icon" href="${base}favicon.svg" type="image/svg+xml">`,
  `<link rel="apple-touch-icon" href="${base}icon-180.png">`,
  `<link rel="manifest" href="${base}manifest.webmanifest">`,
].join("\n");

function staticFiles(): Plugin {
  let base = "/";
  return {
    name: "platform-static-files",
    enforce: "post",
    configResolved(config) { base = config.base; },
    generateBundle: {
      order: "post", // after the HTML and every chunk are in the bundle, so sw.js can list them all
      handler(_options, bundle) {
        for (const name of COPIED) this.emitFile({ type: "asset", fileName: name, source: file("./" + name) });
        const manifest = JSON.parse(file("./manifest.webmanifest").toString());
        manifest.background_color = manifest.theme_color = "#05070C";
        this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: JSON.stringify(manifest, null, 2) });
        this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ v: APP_VERSION }) });
        const files = precacheList([...Object.keys(bundle), ...COPIED, "manifest.webmanifest"]);
        const version = buildVersion(APP_VERSION, files); // from file names only, so tagging the page can't change it
        const sw = injectBuild(file("./sw.js").toString(), { version, files });
        this.emitFile({ type: "asset", fileName: "sw.js", source: sw });
        const page = bundle["index.html"];
        if (page?.type !== "asset") throw new Error("platform-static-files: index.html is missing from the bundle");
        page.source = markRelease(String(page.source), version);
      },
    },
    /* Added after bundling so Vite leaves the root-level files alone. Declared first in <head>, from the
     * configured base, so the browser asks for these and never falls back to the domain's /favicon.ico
     * (which a GitHub Pages project site can't serve). Build with --base=/ for root hosting. */
    transformIndexHtml: {
      order: "post",
      handler: (html) => html.replace(/<meta name="viewport"[^>]*>/, (viewport) => viewport + "\n" + headLinks(base)),
    },
  };
}

export default defineConfig({
  root: "src",
  base: "/the-platform/",
  publicDir: false,
  build: {
    outDir: "../dist", emptyOutDir: true, chunkSizeWarningLimit: 700,
    /* three.js in its own long-lived chunk, named for what it is */
    rollupOptions: { output: { manualChunks: (id: string) => (id.includes("/node_modules/three/") ? "three" : undefined) } },
  },
  plugins: [preact(), staticFiles()],
  worker: { format: "es" },
});
