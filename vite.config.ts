import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const BRIDGE = "http://127.0.0.1:4180";

export default defineConfig({
  root: path.resolve(__dirname, "client"),
  publicDir: path.resolve(__dirname, "client/public"),
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(__dirname, "dist/client"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: BRIDGE,
        changeOrigin: true,
      },
      "/examples.json": {
        target: BRIDGE,
        changeOrigin: true,
      },
      "/studio-api": {
        target: BRIDGE,
        changeOrigin: true,
      },
      "/studio-ws": {
        target: BRIDGE,
        ws: true,
      },
    },
  },
});
