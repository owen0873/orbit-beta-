/// <reference types="vitest" />
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig, loadEnv, type Plugin } from "vite";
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

/**
 * The integration functions (connect, sync, webhooks, cron) use the web-standard Request/Response form, which Vercel
 * runs directly. This adapts them for `npm run dev` / `npm run preview`, and loads server-only settings from .env.local.
 */
function integrationsApi(): Plugin {
  type WebHandler = (request: Request) => Promise<Response> | Response;
  type Module = Record<string, WebHandler | undefined>;
  const routes = [
    { match: (p: string) => p.startsWith("/api/integrations/"), file: "api/integrations/[...path].js" },
    { match: (p: string) => p.startsWith("/api/webhooks/"), file: "api/webhooks/[provider].js" },
    { match: (p: string) => p === "/api/cron", file: "api/cron.js" },
  ];
  type Req = AsyncIterable<Buffer> & { url?: string; originalUrl?: string; method?: string; headers: Record<string, string | string[] | undefined> };
  type Res = { statusCode: number; setHeader(k: string, v: string | string[]): void; end(b?: Buffer | string): void };

  const middleware = (load: (file: string) => Promise<Module>) => async (req: Req, res: Res, next: () => void) => {
    const path = (req.url ?? "").split("?")[0];
    const route = routes.find((r) => r.match(path));
    if (!route) return next();
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v]) headers.append(k, one);
      const method = (req.method ?? "GET").toUpperCase();
      const request = new Request(`http://${req.headers.host ?? "localhost"}${req.url}`, { method, headers, body: method === "GET" || method === "HEAD" ? undefined : Buffer.concat(chunks) });
      const handler = (await load(route.file))[method];
      if (!handler) {
        res.statusCode = 405;
        res.end();
        return;
      }
      const response = await handler(request);
      res.statusCode = response.status;
      response.headers.forEach((v, k) => k !== "set-cookie" && res.setHeader(k, v));
      const cookies = response.headers.getSetCookie?.() ?? [];
      if (cookies.length) res.setHeader("set-cookie", cookies);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      console.error("[integrations api]", e);
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: { code: "server_error", message: "The integration server failed to start." } }));
    }
  };
  const loadEnvFiles = (mode: string) => {
    for (const [k, v] of Object.entries(loadEnv(mode, process.cwd(), ""))) if (process.env[k] === undefined) process.env[k] = v;
  };
  return {
    name: "bloom-integrations-api",
    configureServer(server) {
      loadEnvFiles(server.config.mode);
      server.middlewares.use(middleware(async (file) => (await server.ssrLoadModule(`/${file}`)) as Module));
    },
    configurePreviewServer(server) {
      loadEnvFiles(server.config.mode);
      server.middlewares.use(middleware(async (file) => (await import(pathToFileURL(resolve(file)).href)) as Module));
    },
  };
}

export default defineConfig({
  plugins: [react(), newsApi(), integrationsApi()],
  server: { port: 5173, strictPort: true },
  build: { chunkSizeWarningLimit: 900 },
  test: { environment: "jsdom", globals: true, setupFiles: ["tests/setup.ts"], css: false },
});
