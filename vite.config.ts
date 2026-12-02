/// <reference types="vitest" />
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * On Vercel the files in api/ run as server functions. `npm run dev` and `npm run preview` have no Vercel,
 * so this serves the news function from the local server too (it needs internet access to reach the publishers).
 */
function newsApi(): Plugin {
  type Handler = (req: unknown, res: unknown) => Promise<void>;
  const serve = (load: () => Promise<Handler>) => async (req: { url?: string }, res: { statusCode: number; setHeader(k: string, v: string): void; end(b: string): void }) => {
    try {
      await (await load())(req, res);
    } catch (e) {
      console.error("[news api]", e);
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "The news service failed to start." }));
    }
  };
  const fromDisk = async () => ((await import(pathToFileURL(resolve("api/news.js")).href)) as { default: Handler }).default;
  return {
    name: "bloom-news-api",
    configureServer(server) {
      server.middlewares.use("/api/news", serve(async () => ((await server.ssrLoadModule("/api/news.js")) as { default: Handler }).default));
    },
    configurePreviewServer(server) {
      server.middlewares.use("/api/news", serve(fromDisk));
    },
  };
}

export default defineConfig({
  plugins: [react(), newsApi()],
  server: { port: 5173, strictPort: true },
  build: { chunkSizeWarningLimit: 900 },
  test: { environment: "jsdom", globals: true, setupFiles: ["tests/setup.ts"], css: false },
});
