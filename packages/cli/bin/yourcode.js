#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// dist/ is produced by `npm run build`. `npm install` runs it via the root
// `prepare` script, but a checkout that was never installed, or one where the
// build failed, lands here — say so plainly instead of dumping an ESM resolver
// stack trace that reads like a broken install.
const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");

if (!existsSync(entry)) {
  console.error("yourcode: build output is missing.");
  console.error("");
  console.error(`  expected: ${entry}`);
  console.error("");
  console.error("From the repository root, run:");
  console.error("  npm install");
  console.error("  npm run build");
  process.exit(1);
}

// pathToFileURL keeps this valid on Windows, where a bare `C:\...` string is
// parsed as a URL with protocol "c:" and fails to resolve.
import(pathToFileURL(entry).href).catch((error) => {
  console.error("yourcode failed to start:", error?.message ?? error);
  process.exit(1);
});
