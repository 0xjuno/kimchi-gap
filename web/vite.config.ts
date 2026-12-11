import { defineConfig } from "vite";

// The site is static. Snapshot JSON lives in web/public/data and is copied as-is.
// base is set at build time for GitHub Pages (repo name path); local dev uses "/".
export default defineConfig({
  root: "web",
  base: process.env.VITE_BASE ?? "/",
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: { port: 5173, open: false },
});
