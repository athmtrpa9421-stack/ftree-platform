import type { FastifyInstance } from "fastify";
import { readFile } from "node:fs/promises";

const assets = {
  "/app/assets/styles.css": { file: "assets/styles.css", type: "text/css; charset=utf-8" },
  "/app/assets/app.js": { file: "assets/app.js", type: "text/javascript; charset=utf-8" },
  "/app/assets/icon.svg": { file: "assets/icon.svg", type: "image/svg+xml" },
  "/app/assets/icon-192.png": { file: "assets/icon-192.png", type: "image/png" },
  "/app/assets/icon-512.png": { file: "assets/icon-512.png", type: "image/png" },
  "/app/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json; charset=utf-8" },
  "/app/sw.js": { file: "sw.js", type: "text/javascript; charset=utf-8" }
} as const;

const headers = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
};

export async function registerMobileAppRoutes(app: FastifyInstance): Promise<void> {
  const serveApp = async (_request: unknown, reply: import("fastify").FastifyReply) => {
    const html = await readFile(new URL("../../web/index.html", import.meta.url));
    return reply.headers(headers).header("Cache-Control", "no-cache").type("text/html; charset=utf-8").send(html);
  };

  app.get("/app", async (_request, reply) => reply.redirect("/app/"));
  app.get("/app/", serveApp);

  for (const [url, asset] of Object.entries(assets)) {
    app.get(url, async (_request, reply) => {
      const content = await readFile(new URL("../../web/" + asset.file, import.meta.url));
      return reply
        .headers(headers)
        .header("Cache-Control", url === "/app/sw.js" ? "no-cache" : "public, max-age=300")
        .header(url === "/app/sw.js" ? "Service-Worker-Allowed" : "X-FTREE-Asset", url === "/app/sw.js" ? "/app/" : "sandbox")
        .type(asset.type)
        .send(content);
    });
  }
}
