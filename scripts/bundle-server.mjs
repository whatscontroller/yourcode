/**
 * Bundles the local server (plus @yourcode/core and @yourcode/protocol) into a
 * single ESM file that the packaged desktop app can spawn with Electron's
 * bundled Node runtime.
 *
 *   node scripts/bundle-server.mjs
 */
import { build } from "esbuild";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outdir = path.join(root, "apps/desktop/resources/server");

await fs.mkdir(outdir, { recursive: true });
await build({
  entryPoints: [path.join(root, "packages/server/src/bin.ts")],
  outfile: path.join(outdir, "bin.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: false,
  minify: false,
  legalComments: "none",
  banner: {
    js: [
      "import { createRequire as __yourcodeCreateRequire } from 'node:module';",
      "const require = __yourcodeCreateRequire(import.meta.url);",
    ].join("\n"),
  },
  external: ["electron"],
});

const stats = await fs.stat(path.join(outdir, "bin.js"));
process.stdout.write(`bundled server → apps/desktop/resources/server/bin.js (${(stats.size / 1024).toFixed(0)} KB)\n`);
