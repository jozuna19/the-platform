/* Build-time helpers for sw.js (used by vite.config.mts, never shipped to the browser). */

/* files the service worker should precache: the app shell and every built asset, as paths relative to the
 * base. Leaves out the worker itself, the update check, source maps and the standalone design page. */
const SKIP = new Set(["sw.js", "version.json", "design-playbook.html"]);
export function precacheList(fileNames: string[]): string[] {
  const files = fileNames.filter((f) => !SKIP.has(f) && !f.endsWith(".map") && !f.startsWith("."));
  return ["./", ...[...new Set(files)].sort()];
}

/* changes whenever any shipped file name does, so each build gets its own cache */
export function buildVersion(appVersion: number, files: string[]): string {
  let h = 0x811c9dc5;
  for (const ch of files.join("\n")) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return appVersion + "-" + h.toString(36);
}

const BUILD_LINE = /^const BUILD = \{.*\}; \/\/ @platform-build.*$/m;

/* writes the release version and file list into sw.js in place of its placeholder line */
export function injectBuild(source: string, build: { version: string; files: string[] }): string {
  const matches = source.match(new RegExp(BUILD_LINE.source, "gm")) || [];
  if (matches.length !== 1) throw new Error("sw.js: expected exactly one `const BUILD = …; // @platform-build` line, found " + matches.length);
  return source.replace(BUILD_LINE, "const BUILD = " + JSON.stringify(build) + "; // @platform-build (generated)");
}

/* Tags the built page with its release, so sw.js pins each tab to the release it actually loaded (a page
 * fetched network-first can be newer than the worker that fetched it). Must match RELEASE_TAG in sw.js. */
export function markRelease(html: string, version: string): string {
  if (!/^[\w.-]{1,64}$/.test(version)) throw new Error("index.html: bad release version " + JSON.stringify(version));
  if (html.includes('name="platform-release"')) throw new Error("index.html: already tagged with a release");
  if (!html.includes("</head>")) throw new Error("index.html: no </head> to tag the release in");
  return html.replace("</head>", `<meta name="platform-release" content="${version}">\n</head>`);
}
