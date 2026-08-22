import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. server configuration
  server: {
    // Use different ports to avoid Windows permission issues
    // Tauri mode: 1420, Dev mode: 3000 (higher port, less likely to have permission issues)
    port: host ? 11420 : 21421,
    // Tauri devUrl is fixed to the same port; fail fast instead of serving a
    // second Vite instance that the WebView will never load.
    strictPort: true,
    // Force IPv4 to avoid Windows IPv6 permission issues
    host: "127.0.0.1",
    hmr: host
      ? {
        protocol: "ws",
        host,
        port: 11421,
      }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
