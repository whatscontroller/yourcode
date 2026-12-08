#!/usr/bin/env node
import("../dist/index.js").catch((error) => {
  console.error("yourcode failed to start:", error);
  process.exit(1);
});
