import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import latest from "./lib/latest.mjs";

export default defineConfig({
  plugins: [
    react(),
    { name: "api-latest", configureServer: (server) => void server.middlewares.use("/api/latest", (req, res) => void latest(req, res)) },
  ],
  build: {
    rollupOptions: {
      input: { main: resolve(import.meta.dirname, "index.html"), window: resolve(import.meta.dirname, "demo/window.html") },
    },
  },
});
