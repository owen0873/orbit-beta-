/// <reference types="vitest" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  build: { chunkSizeWarningLimit: 900 },
  test: { environment: "jsdom", globals: true, setupFiles: ["tests/setup.ts"], css: false },
});
