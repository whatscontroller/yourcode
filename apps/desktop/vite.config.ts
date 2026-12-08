import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "chrome124",
    sourcemap: false,
  },
  server: {
    port: 5273,
    strictPort: true,
  },
  resolve: {
    alias: {
      "@yourcode/protocol": path.resolve(import.meta.dirname, "../../packages/protocol/src/index.ts"),
    },
  },
});
