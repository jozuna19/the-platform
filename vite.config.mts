import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";
import { readFileSync } from "node:fs";
import { APP_VERSION } from "./src/version.ts";

const file = (name: string) => readFileSync(new URL(name, import.meta.url));

/* Icons and the manifest are shared with the classic app at the repo root. */
function staticFiles(): Plugin {
  return {
    name: "platform-static-files",
    generateBundle() {
      for (const name of ["icon-180.png", "icon-512.png", "sw.js", "design-playbook.html"]) this.emitFile({ type: "asset", fileName: name, source: file("./" + name) });
      const manifest = JSON.parse(file("./manifest.webmanifest").toString());
      manifest.background_color = manifest.theme_color = "#05070C";
      this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: JSON.stringify(manifest, null, 2) });
      this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ v: APP_VERSION }) });
    },
    /* added after bundling so Vite leaves the root-level files alone */
    transformIndexHtml: {
      order: "post",
      handler: () => [
        { tag: "link", attrs: { rel: "manifest", href: "/the-platform/manifest.webmanifest" }, injectTo: "head" },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: "/the-platform/icon-180.png" }, injectTo: "head" },
      ],
    },
  };
}

export default defineConfig({
  root: "src",
  base: "/the-platform/",
  publicDir: false,
  build: { outDir: "../dist", emptyOutDir: true, chunkSizeWarningLimit: 700 },
  plugins: [preact(), staticFiles()],
  worker: { format: "es" },
});
