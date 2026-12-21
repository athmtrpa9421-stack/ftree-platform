import test from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../src/app.js";

test("mobile workspace serves the sandbox PWA shell with security headers", async () => {
  const app = buildApp({ logger: false });
  try {
    const response = await app.inject({ method: "GET", url: "/app/" });
    assert.equal(response.statusCode, 200);
    assert.match(response.headers["content-type"] ?? "", /text\/html/);
    assert.match(response.headers["content-security-policy"] ?? "", /default-src 'self'/);
    assert.match(response.headers["x-content-type-options"] ?? "", /nosniff/);
    assert.match(response.body, /FTREE — Intelligence Workspace/);
    assert.match(response.body, /data-view="knowledge"/);
  } finally {
    await app.close();
  }
});

test("mobile workspace serves only allowlisted static assets", async () => {
  const app = buildApp({ logger: false });
  try {
    const css = await app.inject({ method: "GET", url: "/app/assets/styles.css" });
    assert.equal(css.statusCode, 200);
    assert.match(css.headers["content-type"] ?? "", /text\/css/);
    assert.match(css.body, /--accent/);

    const js = await app.inject({ method: "GET", url: "/app/assets/app.js" });
    assert.equal(js.statusCode, 200);
    assert.match(js.body, /headers.Authorization/);
    assert.match(js.body, /credentials: "same-origin"/);
    assert.doesNotMatch(js.body, /credentials: "include"/);
    assert.match(js.body, /restoreCookieSession/);
    assert.match(js.body, /loginWithGitHub/);

    const html = await app.inject({ method: "GET", url: "/app/" });
    assert.match(html.body, /id="github-login-button"/);
    assert.match(html.body, /id="github-login-banner"/);
    assert.match(js.body, /headers.Authorization/);
    assert.doesNotMatch(js.body, /ftree-token/);

    const manifest = await app.inject({ method: "GET", url: "/app/manifest.webmanifest" });
    assert.equal(manifest.statusCode, 200);
    const manifestBody = JSON.parse(manifest.body);
    assert.equal(manifestBody.short_name, "FTREE");
    assert.equal(manifestBody.start_url, "/app/");
    assert.equal(manifestBody.scope, "/app/");
    assert.deepEqual(manifestBody.icons.map((icon: { sizes: string }) => icon.sizes), ["192x192", "512x512"]);

    const icon = await app.inject({ method: "GET", url: "/app/assets/icon-192.png" });
    assert.equal(icon.statusCode, 200);
    assert.match(icon.headers["content-type"] ?? "", /image\/png/);

    const worker = await app.inject({ method: "GET", url: "/app/sw.js" });
    assert.equal(worker.statusCode, 200);
    assert.equal(worker.headers["service-worker-allowed"], "/app/");
    assert.match(worker.body, /ftree-shell-v1/);
    assert.doesNotMatch(worker.body, /api\/v1/);

    const unknown = await app.inject({ method: "GET", url: "/app/assets/../../.env" });
    assert.equal(unknown.statusCode, 404);
  } finally {
    await app.close();
  }
});
