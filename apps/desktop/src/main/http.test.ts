import type { BridgeEvent } from "../../../../engine/node/src/shared/effort.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { MAX_UPLOAD_BYTES } from "../../../../engine/node/src/shared/attachments.ts";
import { bridgeMethods } from "../../../../engine/node/src/shared/bridgeMethods.ts";
import { allowedHost, allowedOrigin, encoding, MAX_BODY_BYTES, PENDING, serveBridge, staticFile } from "./http.ts";

test("only localhost and tailnet names may call the bridge", () => {
  for (const h of ["localhost", "localhost:5190", "127.0.0.1:5199", "[::1]:5199", "example-device.example-tailnet.ts.net", "x.ts.net:8447"])
    assert.ok(allowedHost(h), h);
  for (const h of [undefined, "", "evil.com", "ts.net.evil.com", "localhost.evil.com", "192.168.1.5:5199"])
    assert.ok(!allowedHost(h), String(h));
});

test("only the app's own pages may call it from a browser: its dev server, or a tailnet name", () => {
  const dev = "http://localhost:5190/";
  for (const o of [undefined, "http://localhost:5190", "http://127.0.0.1:5190", "https://example-device.example-tailnet.ts.net:8445", "https://m.example-tailnet.ts.net"])
    assert.ok(allowedOrigin(o, dev), String(o));
  for (const o of ["http://localhost:5173", "http://127.0.0.1:5196", "http://localhost", "https://evil.com", "http://evil.ts.net", "https://localhost:5190", "http://localhost.evil.com", "https://ts.net.evil.com", "null", ""])
    assert.ok(!allowedOrigin(o, dev), o);
  // Packaged (no dev server): no http origin at all; tailnet pages still may.
  assert.ok(!allowedOrigin("http://localhost:5190", undefined));
  assert.ok(allowedOrigin("https://m.example-tailnet.ts.net", undefined));
  // The built app served by the bridge itself: same origin as the Host it calls.
  assert.ok(allowedOrigin("http://localhost:5199", undefined, "localhost:5199"));
  assert.ok(allowedOrigin("http://127.0.0.1:5199", undefined, "127.0.0.1:5199"));
  assert.ok(!allowedOrigin("http://localhost:5173", undefined, "localhost:5199"));
  assert.ok(!allowedOrigin("http://evil.com:5199", undefined, "evil.com:5199"));
});

test("brotli when accepted, else gzip, else none", () => {
  assert.equal(encoding("gzip, deflate, br, zstd"), "br");
  assert.equal(encoding("gzip"), "gzip");
  assert.equal(encoding("deflate"), undefined);
  assert.equal(encoding(undefined), undefined);
});

/** One raw HTTP call (fetch would not let us set Host). */
function call(port: number, method: string, path: string, opts: { host?: string; body?: string; headers?: Record<string, string> } = {}) {
  return callRaw(port, method, path, opts).then(({ status, body }) => ({ status, body }));
}
/** The same, with headers, decoding a compressed body. */
function callRaw(port: number, method: string, path: string, opts: { host?: string; body?: string; headers?: Record<string, string> } = {}) {
  const headers = { host: opts.host ?? "localhost", ...(method === "POST" ? { "content-type": "application/json" } : {}), ...opts.headers };
  return new Promise<{ status: number; body: string; headers: Record<string, any>; wire: number }>((resolve, reject) => {
    const req = request({ port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        const enc = res.headers["content-encoding"];
        const body = (enc === "br" ? brotliDecompressSync(raw) : enc === "gzip" ? gunzipSync(raw) : raw).toString("utf8");
        resolve({ status: res.statusCode!, body, headers: res.headers, wire: raw.length });
      });
    });
    req.on("error", reject);
    req.end(opts.body);
  });
}

test("serves the method table: list, call with JSON args, errors, unknown names, bad hosts, events", async (t) => {
  const subs = new Set<(c: BridgeEvent) => void>();
  const server = serveBridge(
    {
      board: async (effort: string) => (effort === "cold" ? PENDING : { name: effort }),
      send: async () => undefined,
      fail: async () => {
        throw new Error("rex-effort -e x: no Rex session named x");
      },
      refused: async () => {
        // What the SDK throws when the engine refuses a request's input, such as a setting of the wrong type.
        throw Object.assign(new Error("Engine operation failed"), { cause: Object.assign(new Error("nudge_after: expected a whole number"), { name: "EngineError", code: "invalid_request" }) });
      },
      broken: async () => {
        throw Object.assign(new Error("engine fault"), { name: "EngineError", code: "operation_failed" });
      },
    },
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;

  assert.deepEqual(JSON.parse((await call(port, "GET", "/bridge")).body), ["board", "send", "fail", "refused", "broken"]);
  assert.deepEqual(await call(port, "POST", "/bridge/board", { body: '["Mac app"]' }), { status: 200, body: '{"name":"Mac app"}' });
  // Nothing loaded yet: answered at once, never held open for the slow CLI run (a change event follows).
  assert.deepEqual(await call(port, "POST", "/bridge/board", { body: '["cold"]' }), { status: 202, body: "null" });
  assert.deepEqual(await call(port, "POST", "/bridge/send", { body: '["e","block:1","hi"]', host: "m.example-tailnet.ts.net" }), { status: 200, body: "null" });
  // A session that is not there is a stale link, not a server failure (EFT-263).
  const failed = await call(port, "POST", "/bridge/fail");
  assert.equal(failed.status, 404);
  assert.deepEqual(JSON.parse(failed.body), { error: "rex-effort -e x: no Rex session named x", code: "not_found" });
  // Input the engine refused is a client error too; a fault inside it is still a server failure.
  assert.deepEqual(await call(port, "POST", "/bridge/refused"), { status: 400, body: '{"error":"Engine operation failed","code":"invalid_request"}' });
  assert.equal((await call(port, "POST", "/bridge/broken")).status, 500);
  assert.equal((await call(port, "POST", "/bridge/toString")).status, 404); // own methods only, not the prototype's
  assert.equal((await call(port, "GET", "/bridge/board")).status, 404);
  // A malformed body is the caller's mistake, answered 400 with the reason, never a server failure (EFT-302).
  assert.deepEqual(await call(port, "POST", "/bridge/board", { body: '{"a":1}' }),
    { status: 400, body: '{"error":"body must be a JSON array of arguments","code":"invalid_request"}' });
  const truncated = await call(port, "POST", "/bridge/board", { body: "[" });
  assert.equal(truncated.status, 400);
  assert.match(JSON.parse(truncated.body).error, /^body is not JSON: /);
  assert.equal((await call(port, "POST", "/bridge/board", { body: "[]", host: "evil.com" })).status, 403);
  assert.equal((await call(port, "GET", "/bridge/events", { host: "evil.com" })).status, 403);

  // CSRF: a page on another site can send a "simple" request (text/plain, no preflight) with a Host that passes.
  const csrf = { body: '["e","block:1","rm -rf"]', host: "127.0.0.1:5199" };
  assert.equal((await call(port, "POST", "/bridge/board", { ...csrf, headers: { "content-type": "text/plain" } })).status, 415);
  assert.equal((await call(port, "POST", "/bridge/board", { ...csrf, headers: { "content-type": "" } })).status, 415);
  assert.equal((await call(port, "POST", "/bridge/board", { ...csrf, headers: { origin: "https://evil.com" } })).status, 403);
  assert.equal((await call(port, "GET", "/bridge/events", { headers: { origin: "https://evil.com" } })).status, 403);
  assert.equal((await call(port, "GET", "/bridge", { headers: { origin: "https://evil.com" } })).status, 403);
  // The app's own page on the tailnet, through `tailscale serve`: Origin and Host are the ts.net name.
  const tailnet = { host: "example-device.example-tailnet.ts.net:8445", headers: { origin: "https://example-device.example-tailnet.ts.net:8445", "content-type": "application/json; charset=utf-8" } };
  assert.deepEqual(await call(port, "POST", "/bridge/board", { ...tailnet, body: '["Mac app"]' }), { status: 200, body: '{"name":"Mac app"}' });

  // Events: a change pushed to subscribers arrives as an SSE data line.
  const got = await new Promise<string>((resolve, reject) => {
    const req = request({ port, path: "/bridge/events", headers: { host: "localhost" } }, (res) => {
      assert.equal(res.headers["content-type"], "text/event-stream");
      let buf = "";
      res.on("data", (c) => {
        buf += c;
        const m = buf.match(/^data: (.*)$/m);
        if (m) {
          req.destroy();
          resolve(m[1]);
        }
      });
      setImmediate(() => subs.forEach((s) => s({ block: "block:1" })));
    });
    req.on("error", reject);
    req.end();
  });
  assert.deepEqual(JSON.parse(got), { block: "block:1" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(subs.size, 0); // a closed stream unsubscribes
});

test("a POST body over the limit is refused with 413; the limit fits one largest upload", async (t) => {
  const json = JSON.stringify(["effort", "block:00000003-e94c", "x".repeat(200), "A".repeat(Math.ceil(MAX_UPLOAD_BYTES / 3) * 4)]);
  assert.ok(Buffer.byteLength(json) <= MAX_BODY_BYTES);
  const server = serveBridge({ upload: async (...a: string[]) => a.join("").length }, () => () => {}, 100);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  assert.deepEqual(await call(port, "POST", "/bridge/upload", { body: '["a","b"]' }), { status: 200, body: "2" });
  const big = JSON.stringify(["x".repeat(200)]);
  assert.equal((await call(port, "POST", "/bridge/upload", { body: big })).status, 413); // by content-length
  const chunked = await call(port, "POST", "/bridge/upload", { body: big, headers: { "transfer-encoding": "chunked" } });
  assert.equal(chunked.status, 413); // counted while read
  assert.match(JSON.parse(chunked.body).error, /over 100 bytes/);
});

test("JSON over 1 KB is compressed when the client accepts it; small answers and SSE are not", async (t) => {
  const big = { text: "word ".repeat(2000) };
  const subs = new Set<(c: BridgeEvent) => void>();
  const server = serveBridge({ big: async () => big, small: async () => ({ a: 1 }) }, (cb) => (subs.add(cb), () => subs.delete(cb)));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  for (const enc of ["br", "gzip"]) {
    const r = await callRaw(port, "POST", "/bridge/big", { headers: { "accept-encoding": enc } });
    assert.equal(r.headers["content-encoding"], enc);
    assert.ok(r.wire < 1000, `${enc}: ${r.wire} bytes on the wire`);
    assert.deepEqual(JSON.parse(r.body), big);
  }
  const plain = await callRaw(port, "POST", "/bridge/big");
  assert.equal(plain.headers["content-encoding"], undefined);
  assert.deepEqual(JSON.parse(plain.body), big);
  const small = await callRaw(port, "POST", "/bridge/small", { headers: { "accept-encoding": "br" } });
  assert.equal(small.headers["content-encoding"], undefined);
  assert.equal(small.body, '{"a":1}');
  // SSE: never compressed (a compressor would hold events back).
  const sse = await new Promise<Record<string, any>>((resolve, reject) => {
    const req = request({ port, path: "/bridge/events", headers: { host: "localhost", "accept-encoding": "br, gzip" } }, (res) => {
      resolve(res.headers);
      req.destroy();
    });
    req.on("error", () => {});
    req.end();
    setTimeout(() => reject(new Error("no headers")), 2000);
  });
  assert.equal(sse["content-encoding"], undefined);
});

function renderer() {
  const root = mkdtempSync(join(tmpdir(), "renderer-"));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "index.html"), '<!doctype html><html><head><script src="./assets/index-abc.js"></script></head></html>');
  writeFileSync(join(root, "assets/index-abc.js"), "console.log(1);".repeat(200));
  writeFileSync(join(root, "assets/index-abc.css"), "a{}");
  writeFileSync(join(root, ".secret"), "x");
  writeFileSync(join(root, "manifest.webmanifest"), '{"start_url":"/"}');
  writeFileSync(join(root, "apple-touch-icon.png"), "png");
  return root;
}

test("staticFile: files, app routes to index.html, traversal and dotfiles refused", async () => {
  const root = renderer();
  assert.equal(await staticFile(root, "/assets/index-abc.js"), join(root, "assets/index-abc.js"));
  assert.equal(await staticFile(root, "/"), join(root, "index.html"));
  assert.equal(await staticFile(root, "/local/Demo/block:0001"), join(root, "index.html"));
  assert.equal(await staticFile(root, "/assets/gone-123.js"), null); // a missing asset is a 404, not the HTML
  for (const p of ["/../etc/passwd", "/assets/../../x", "/%2e%2e/%2e%2e/etc/passwd", "/..%2fpackage.json", "/assets/..%5c..%5cx", "/.secret", "/%00", "/assets/%E0%A4%A", "/.%E0"])
    assert.equal(await staticFile(root, p), null, p);
});

test("staticFile: what is a file comes from the build, not from a dot in the path (EFT-315, EFT-316)", async () => {
  const root = renderer();
  const page = join(root, "index.html");
  // Effort names may have dots (checkEffort allows them): a page, not a missing file.
  for (const p of ["/local/v1.2", "/local/qa-s2-x.lock", "/local/a.b/block%3Ax", "/studio/v1.2%40studio", "/local/v1.2/"])
    assert.equal(await staticFile(root, p), page, p);
  // A link with broken percent-encoding is the router's to answer: its Page not found, with a way home.
  for (const p of ["/local/%E0%A4%A", "/local/%ZZ", "/%E0%A4%A"]) assert.equal(await staticFile(root, p), page, p);
  // A browser fetching a subresource never gets the HTML for a file that is not there; a navigation does.
  assert.equal(await staticFile(root, "/icon-1024.png", "image"), null);
  assert.equal(await staticFile(root, "/local/v1.2", "script"), null);
  assert.equal(await staticFile(root, "/local/v1.2", "document"), page);
  assert.equal(await staticFile(root, "/apple-touch-icon.png", "image"), join(root, "apple-touch-icon.png"));
  // A navigation is a page even under the build's folder: a connection may be named "assets".
  assert.equal(await staticFile(root, "/assets/v1.2%40assets", "document"), page);
  assert.equal(await staticFile(root, "/assets/gone-123.js", "script"), null);
  assert.equal(await staticFile(root, "/assets/index-abc.js", "document"), join(root, "assets/index-abc.js"));
});

test("serves the built renderer: types, cache headers, SPA fallback, compression, same checks as /bridge", async (t) => {
  const root = renderer();
  const server = serveBridge({ board: async () => ({}) }, () => () => {}, undefined, root);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;

  const index = await callRaw(port, "GET", "/local/Mac-app/block:1");
  assert.equal(index.status, 200);
  assert.match(index.headers["content-type"], /^text\/html/);
  assert.equal(index.headers["cache-control"], "no-cache");
  assert.match(index.body, /<head>\s*<base href="\/" \/>/); // relative asset URLs resolve from the root
  const js = await callRaw(port, "GET", "/assets/index-abc.js", { headers: { "accept-encoding": "gzip" } });
  assert.equal(js.status, 200);
  assert.match(js.headers["content-type"], /^text\/javascript/);
  assert.match(js.headers["cache-control"], /immutable/);
  assert.equal(js.headers["content-encoding"], "gzip");
  assert.equal(js.body, "console.log(1);".repeat(200));
  const css = await callRaw(port, "GET", "/assets/index-abc.css", { headers: { "accept-encoding": "br" } });
  assert.equal(css.headers["content-encoding"], undefined); // under 1 KB
  assert.equal(css.headers["content-length"], "3");
  const head = await callRaw(port, "HEAD", "/assets/index-abc.js");
  assert.equal(head.status, 200);
  assert.equal(head.body, "");

  // Add to Home Screen: the manifest and its icons at the root, by their real types (a browser ignores a manifest
  // served as octet-stream), and a missing icon is a 404, not the HTML.
  const manifest = await callRaw(port, "GET", "/manifest.webmanifest");
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers["content-type"], "application/manifest+json");
  assert.equal(manifest.headers["cache-control"], "no-cache");
  assert.equal((await callRaw(port, "GET", "/apple-touch-icon.png")).headers["content-type"], "image/png");
  assert.equal((await call(port, "GET", "/icon-1024.png", { headers: { "sec-fetch-dest": "image" } })).status, 404);
  assert.equal((await call(port, "GET", "/assets/gone-1.js")).status, 404);
  // A reload or deep link of an effort with a dot in its name, or of a link with broken encoding: the app (EFT-315/316).
  for (const p of ["/local/v1.2", "/local/a.b/block%3Ax", "/local/%E0%A4%A"]) {
    const res = await callRaw(port, "GET", p, { headers: { "sec-fetch-dest": "document" } });
    assert.equal(res.status, 200, p);
    assert.match(res.headers["content-type"], /^text\/html/, p);
  }
  assert.equal((await call(port, "GET", "/.secret")).status, 404);
  assert.equal((await call(port, "GET", "/%2e%2e/%2e%2e/etc/passwd")).status, 404);
  assert.equal((await call(port, "GET", "/", { host: "evil.com" })).status, 403);
  assert.equal((await call(port, "GET", "/assets/index-abc.js", { host: "evil.com" })).status, 403);
  assert.equal((await call(port, "GET", "/", { headers: { origin: "https://evil.com" } })).status, 403);
  assert.equal((await call(port, "POST", "/", { body: "[]" })).status, 404); // GET and HEAD only
  // The page it serves may call the bridge: its Origin is the Host it called.
  assert.equal((await call(port, "POST", "/bridge/board", { host: `localhost:${port}`, body: "[]", headers: { origin: `http://localhost:${port}` } })).status, 200);
});

test("without a root, only the bridge answers", async (t) => {
  const server = serveBridge({}, () => () => {});
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  assert.equal((await call((server.address() as AddressInfo).port, "GET", "/")).status, 404);
});

test("says its version and methods to another Effort, and answers a request from one for this host alone", async (t) => {
  const events: string[] = [];
  const server = serveBridge(
    { portfolio: async () => ["mine", "another host's"], hosts: async () => ["studio"] },
    (cb) => (events.push("all"), cb({}), () => {}),
    undefined,
    undefined,
    { info: { version: "1.2.3" }, own: { handlers: { portfolio: async () => ["mine"] }, subscribe: (cb) => (events.push("own"), cb({}), () => {}) } },
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => (server.closeAllConnections(), server.close()));
  const port = (server.address() as AddressInfo).port;
  const via = { "x-effort-via": "1" };

  assert.deepEqual(JSON.parse((await call(port, "GET", "/bridge/info")).body), { version: "1.2.3", auth: false, methods: ["portfolio", "hosts"] });
  assert.deepEqual(JSON.parse((await call(port, "GET", "/bridge/info", { headers: via })).body), { version: "1.2.3", auth: false, methods: ["portfolio"] });
  assert.equal((await call(port, "GET", "/bridge/info", { host: "evil.com" })).status, 403); // the same checks as every path

  assert.deepEqual(JSON.parse((await call(port, "POST", "/bridge/portfolio", { body: "[]" })).body), ["mine", "another host's"]);
  assert.deepEqual(JSON.parse((await call(port, "POST", "/bridge/portfolio", { body: "[]", headers: via })).body), ["mine"]);
  assert.equal((await call(port, "POST", "/bridge/hosts", { body: "[]", headers: via })).status, 404); // not one of its own

  for (const headers of [{}, via]) {
    const res = await fetch(`http://127.0.0.1:${port}/bridge/events`, { headers });
    await res.body!.getReader().read();
    await res.body!.cancel().catch(() => {});
  }
  assert.deepEqual(events, ["all", "own"]);
});

test("with a password, the bridge answers a request that carries it or a signed-in browser, and nobody else", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "bridge-auth-"));
  writeFileSync(join(root, "index.html"), "<html><head></head><body>app</body></html>");
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "assets", "app.js"), "app()");
  let auth: { password: string | null; names: string[] } = { password: "s3cret", names: ["effort.example.com", "*.pods.example.com"] };
  const server = serveBridge({ portfolio: async () => ["mine"] }, (cb) => (cb({}), () => {}), undefined, root, { info: { version: "1.2.3" }, auth: () => auth, pingMs: 20 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => (server.closeAllConnections(), server.close(), rmSync(root, { recursive: true, force: true })));
  const port = (server.address() as AddressInfo).port;
  const bearer = { authorization: "Bearer s3cret" };

  // Nothing of the bridge without the password; info says one is asked for and lists no methods.
  assert.deepEqual(JSON.parse((await call(port, "GET", "/bridge/info")).body), { version: "1.2.3", auth: true, methods: [] });
  for (const [method, path] of [["GET", "/bridge"], ["GET", "/bridge/events"], ["POST", "/bridge/portfolio"]] as const) {
    const res = await call(port, method, path, { body: method === "POST" ? "[]" : undefined });
    assert.equal(res.status, 401, path);
    assert.equal(JSON.parse(res.body).auth, true);
  }
  assert.equal((await call(port, "POST", "/bridge/portfolio", { body: "[]", headers: { authorization: "Bearer wrong" } })).status, 401);
  // Another Effort carries it on every request.
  assert.deepEqual(JSON.parse((await call(port, "GET", "/bridge/info", { headers: bearer })).body).methods, ["portfolio"]);
  assert.equal((await call(port, "POST", "/bridge/portfolio", { body: "[]", headers: bearer })).body, '["mine"]');

  // A browser gets the sign-in page in place of the app, the assets as they are, and a cookie for the right password.
  const page = await call(port, "GET", "/local/Demo");
  assert.match(page.body, /Sign in to Effort/);
  assert.doesNotMatch(page.body, /app<\/body>/);
  assert.equal((await call(port, "GET", "/assets/app.js")).body, "app()");
  assert.equal((await call(port, "POST", "/bridge/login", { body: '["wrong"]' })).status, 401);
  assert.equal((await call(port, "POST", "/bridge/login", { body: '["s3cret"]', headers: { "content-type": "text/plain" } })).status, 415); // a form on another site
  const login = await callRaw(port, "POST", "/bridge/login", { body: '["s3cret"]', host: "studio.x.ts.net", headers: { origin: "https://studio.x.ts.net" } });
  assert.equal(login.status, 200);
  const set = String(login.headers["set-cookie"]);
  assert.match(set, /^effort_session=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  assert.doesNotMatch(set, /s3cret/);
  const cookie = { cookie: `theme=dark; ${set.split(";")[0]}` };
  assert.equal((await call(port, "POST", "/bridge/portfolio", { body: "[]", headers: cookie })).body, '["mine"]');
  assert.match((await call(port, "GET", "/local/Demo", { headers: cookie })).body, /app<\/body>/);
  assert.match(String((await callRaw(port, "POST", "/bridge/logout", { body: "[]" })).headers["set-cookie"]), /^effort_session=; .*Max-Age=0/);

  // Its other names are answered with the password, and their own pages may call it.
  assert.equal((await call(port, "POST", "/bridge/portfolio", { body: "[]", host: "effort.example.com", headers: { ...bearer, origin: "https://effort.example.com" } })).status, 200);
  assert.equal((await call(port, "GET", "/bridge/info", { host: "a1.pods.example.com:8443" })).status, 200);
  assert.equal((await call(port, "GET", "/bridge/info", { host: "pods.example.com" })).status, 403);
  assert.equal((await call(port, "POST", "/bridge/portfolio", { body: "[]", host: "effort.example.com", headers: { ...bearer, origin: "https://evil.com" } })).status, 403);

  // A new password signs the browser out; ten wrong ones in a row lock sign-in for a while.
  auth = { ...auth, password: "another" };
  assert.equal((await call(port, "POST", "/bridge/portfolio", { body: "[]", headers: cookie })).status, 401);
  for (let i = 0; i < 10; i++) assert.equal((await call(port, "POST", "/bridge/login", { body: '["wrong"]' })).status, 401);
  assert.equal((await call(port, "POST", "/bridge/login", { body: '["another"]' })).status, 429);

  // An open event stream ends when the password changes: its client signs in again.
  auth = { ...auth, password: "s3cret" };
  const ended = new Promise<void>((resolve, reject) => {
    const req = request({ port, method: "GET", path: "/bridge/events", headers: { host: "localhost", ...bearer } }, (res) => {
      res.resume();
      res.on("end", resolve);
      auth = { ...auth, password: "changed" };
    });
    req.on("error", reject);
    req.end();
  });
  await ended;

  // No password: open as before on localhost and the tailnet, and the other names are not answered at all.
  auth = { ...auth, password: null };
  assert.equal((await call(port, "POST", "/bridge/portfolio", { body: "[]" })).status, 200);
  assert.match((await call(port, "GET", "/local/Demo")).body, /app<\/body>/);
  const refused = await call(port, "GET", "/bridge/info", { host: "effort.example.com" });
  assert.equal(refused.status, 403);
  assert.match(refused.body, /serve --password show/);
});

test("remote callers cannot dispatch engine protocol requests or bypass bridge authentication", async (t) => {
  const { handlers } = await import("./handlers.ts");
  const { httpHandlers, publicHandlers } = await import("@effort/gateway");
  const rendererMethods = Object.keys(bridgeMethods(async () => undefined));
  const desktopOnly = ["openSetupTerminal", "removeLinearKey", "saveLinearKey"];
  assert.deepEqual(Object.keys(publicHandlers(Object.fromEntries(rendererMethods.map(name => [name, true])))),
    rendererMethods.filter(name => !desktopOnly.includes(name)));
  let polls = 0;
  let privateCalls = 0;
  const denied = ["linear-credential-changed", "requestEngine", "saveLinearKey", "removeLinearKey", "openSetupTerminal"];
  const privateHandlers = Object.fromEntries(denied.map(name => [name, async () => { privateCalls++; }]));
  const publicSurface = httpHandlers({ ...handlers, ...privateHandlers, poll: async () => { polls++; } }, { ready: () => true });
  const subscribe = () => () => {};
  const server = serveBridge(publicSurface, subscribe, undefined, undefined, {
    auth: () => ({ password: "fixture", names: [] }),
    own: { handlers: publicSurface, subscribe },
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = (server.address() as AddressInfo).port;
  const host = "studio.x.ts.net";
  const body = JSON.stringify({ id: 1, version: 1, op: "poll", params: {} });
  const forwarded = { "x-effort-via": "fixture" };
  assert.equal((await call(port, "POST", "/bridge/poll", { host, body, headers: forwarded })).status, 401);
  const authorized = { ...forwarded, authorization: "Bearer fixture" };
  // An engine protocol envelope is no argument list: refused as a malformed request, never dispatched.
  assert.equal((await call(port, "POST", "/bridge/poll", { host, body, headers: authorized })).status, 400);
  const discovered = JSON.parse((await call(port, "GET", "/bridge/info", { host, headers: authorized })).body);
  for (const name of denied) {
    assert.equal(discovered.methods.includes(name), false);
    assert.equal((await call(port, "POST", "/bridge/" + name, { host, body: "[]", headers: authorized })).status, 404);
  }
  assert.equal(privateCalls, 0);
  assert.equal(polls, 0);
  assert.equal((await call(port, "POST", "/bridge/poll", { host, body: "[]", headers: authorized })).status, 200);
  assert.equal(polls, 1);
});
