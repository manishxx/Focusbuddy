/**
 * The attention ladder, for the e2e suites, taken from the real module instead of
 * hand-copied (D-036 N4).
 *
 * Both suites used to mirror `deriveAttention` in a local `derive()`. The Day 09
 * `www.`-stripping bug (D-031) is what that costs: two copies of one rule drift, and
 * the copy in the test then ratifies whatever the shipped code does. So this builds
 * `src/core/session/attention.ts` with the project's own bundler — the same Vite that
 * produces `dist/sw.js` from it — and hands back the function the extension runs.
 *
 * It is not read out of `dist/sw.js` itself because that file is minified and has no
 * export surface; this is the same source through the same pipeline.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "vite";

const src = fileURLToPath(new URL("../../src/", import.meta.url));

/** @returns {Promise<{ deriveAttention: (s: { idleState: string, browserFocused: boolean }) => string, isAbsent: (a: string) => boolean }>} */
export async function loadDerivation() {
  const out = mkdtempSync(join(tmpdir(), "fb-derive-"));
  await build({
    configFile: false,
    root: src,
    publicDir: false,
    logLevel: "error",
    build: {
      outDir: out,
      emptyOutDir: false,
      target: "node20",
      sourcemap: false,
      copyPublicDir: false,
      minify: false,
      lib: { entry: join(src, "core/session/attention.ts"), formats: ["es"], fileName: () => "attention.mjs" },
    },
  });
  const mod = await import(pathToFileURL(join(out, "attention.mjs")).href);
  if (typeof mod.deriveAttention !== "function") throw new Error("deriveAttention missing from the built module");
  return mod;
}
