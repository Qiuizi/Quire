import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Tauri 期望固定端口，且不要清屏；其余按普通 Vite 应用配置。
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 4096,
  },
  optimizeDeps: {
    exclude: ["@silurus/ooxml"],
  },
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "jsdom",
  },
});