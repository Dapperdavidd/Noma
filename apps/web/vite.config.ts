import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": process.env.NOMA_API_TARGET || "http://127.0.0.1:8080" },
  },
  optimizeDeps: {
    // Left out of dependency pre-bundling on purpose. The renderer ships a web
    // worker that the optimiser cannot rewrite, so pre-bundling it breaks tile
    // loading in development; excluding it also stops the dev server
    // discovering it mid-session and reloading the page, which is the other
    // thing that goes wrong if it is simply left unlisted.
    exclude: ["maplibre-gl"],
  },
  build: {
    // The renderer is a single large library in its own lazily loaded chunk.
    // Splitting it further would not reduce what a map view costs, so the
    // warning is raised past it rather than left to cry wolf on every build.
    chunkSizeWarningLimit: 1200,
  },
});
