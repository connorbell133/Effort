import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, createBrotliCompress, createGzip, gzip } from "node:zlib";
import { authorized, passwordMatches, SESSION_COOKIE, sessionToken, signInPage } from "./bridgeAuth.ts";
import { PENDING, type Handlers } from "./bridgePolicy.ts";
import { allowedHost } from "./hostAddress.ts";
import { isHostUnavailable } from "./engineAvailability.ts";
import { BadRequest, isBadRequest } from "./badRequest.ts";
import { isNotFound } from "./notFound.ts";
import { privateProjectMethods, type PrivateProjectPeer } from "./privateProjectPeer.ts";

export { allowedHost, PENDING, type Handlers };

// A 25 MiB bridge upload, base64 encoded, and room for the JSON envelope.
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/**
 * A browser page's Origin, when it sends one: the app's own pages only (the dev server the main process loads,
 * `devUrl` = ELECTRON_RENDERER_URL, or a tailnet name through `tailscale serve`). Anything else is another site's
 * page making a cross-origin request (CSRF), including any other dev server on this Mac.
 */
export function allowedOrigin(origin: string | undefined, devUrl = process.env.ELECTRON_RENDERER_URL, host?: string, names: readonly string[] = []): boolean {
  if (origin === undefined) return true; // not a browser, or a same-origin GET
  try {
    const u = new URL(origin);
    // One of this bridge's own names (`names`), behind a proxy that keeps the Host: the page it serves itself.
    if (u.protocol === "https:") return u.hostname.endsWith(".ts.net") || (!!host && u.host === host.toLowerCase() && allowedHost(host, names));
    // The built app this server serves itself, opened at http://localhost:PORT: same origin as the request's Host.
    if (u.protocol === "http:" && host && u.host === host.toLowerCase() && allowedHost(host)) return true;
    if (u.protocol !== "http:" || !devUrl || !["localhost", "127.0.0.1"].includes(u.hostname)) return false;
    const dev = new URL(devUrl);
    return dev.protocol === "http:" && ["localhost", "127.0.0.1"].includes(dev.hostname) && u.port === dev.port;
  } catch {
    return false; // "null" (sandboxed iframe, file://) and garbage
  }
}

/** The largest POST body: one upload's base64 (4/3 of its bytes) plus room for its other arguments. */
export const MAX_BODY_BYTES = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 64 * 1024;
class TooLarge extends Error {}
export { isBadRequest };
async function body(req: IncomingMessage, limit: number): Promise<unknown[]> {
  if (Number(req.headers["content-length"]) > limit) throw new TooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new TooLarge();
    chunks.push(chunk);
  }
  const s = Buffer.concat(chunks).toString("utf8");
  let args: unknown;
  try { args = s ? JSON.parse(s) : []; } catch (e) { throw new BadRequest("body is not JSON: " + (e as Error).message); }
  if (!Array.isArray(args)) throw new BadRequest("body must be a JSON array of arguments");
  return args;
}

/** The smallest body worth compressing; SSE is never compressed (a compressor buffers it). */
export const COMPRESS_MIN = 1024;
/** brotli when the client takes it, else gzip, else none. Level 4 / quality 4: 2.5 MB of JSON in about 30 ms. */
export function encoding(accept: string | string[] | undefined): "br" | "gzip" | undefined {
  const a = String(accept ?? "");
  return /\bbr\b/.test(a) ? "br" : /\bgzip\b/.test(a) ? "gzip" : undefined;
}
const ZOPTS = { br: { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }, gzip: { level: 4 } };
const compress = { br: promisify(brotliCompress), gzip: promisify(gzip) };

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

/**
 * The file under `root` a GET for `path` serves: the file itself, index.html for an app page, or null (404): a
 * missing asset, a traversal out of root, a dotfile.
 *
 * What is a file is decided by what the build has, never by how the path looks: an effort may be named `v1.2` or
 * `x.lock`, and a link may carry percent-encoding the router, not this server, should answer (EFT-315, EFT-316). A
 * path is an asset when the file exists, or when it is under one of the build's folders (`assets/`), where a missing
 * file is a stale hashed name and must not be answered with the HTML, or when the browser says it is fetching a
 * subresource (`dest`, its Sec-Fetch-Dest: an image, a script, a manifest), which HTML never is. Every other path is a
 * page of the app, and its router says what is there.
 */
export async function staticFile(root: string, path: string, dest?: string): Promise<string | null> {
  const base = resolve(root);
  const isDir = (dir: string) => stat(join(base, dir)).then((s) => s.isDirectory(), () => false);
  const unsafe = (segments: string[]) => segments.some((s) => s === ".." || s.startsWith(".") || s.includes("\\") || s.includes("\0"));
  // The page in place of a path that names no file: never for a subresource, which HTML cannot stand in for.
  const page = () => (dest && !PAGE_DESTS.has(dest) ? null : join(base, "index.html"));
  let p: string;
  try {
    p = decodeURIComponent(path);
  } catch {
    // Not a name any file has. Under a build folder it is a broken asset URL; anywhere else, a page's link.
    const [first = ""] = path.split("/").filter(Boolean);
    return unsafe([first]) || (!NAVIGATIONS.has(dest ?? "") && first && (await isDir(first))) ? null : page();
  }
  if (unsafe(p.split(/[\\/]/))) return null;
  const file = resolve(base, "." + p);
  if (file !== base && !file.startsWith(base + sep)) return null;
  if (await stat(file).then((s) => s.isFile(), () => false)) return file;
  // Only a folder the build made (assets/) holds assets: a page path like /local/v1.2 is never under one. A
  // navigation is always a page, so even a connection named "assets" opens.
  const segments = p.split("/").filter(Boolean);
  if (!NAVIGATIONS.has(dest ?? "") && segments.length > 1 && (await isDir(segments[0]!))) return null;
  return page();
}

/** Sec-Fetch-Dest values of a request for a page: a navigation, a frame, or a script's fetch (which may ask for one). */
const PAGE_DESTS = new Set(["document", "iframe", "frame", "embed", "object", "empty"]);
/** Sec-Fetch-Dest values of a browser opening a page at the path: never an asset, whatever folder it names. */
const NAVIGATIONS = new Set(["document", "iframe", "frame"]);

/** True when a GET for `path` is answered with the app's page (index.html), not one of its files. */
export async function isAppPage(root: string, path: string, dest?: string): Promise<boolean> {
  return (await staticFile(root, path, dest)) === join(resolve(root), "index.html");
}

/**
 * The bridge over HTTP, for a browser with no preload (the user's other devices, through `tailscale serve`):
 * GET /bridge lists the methods, POST /bridge/NAME takes the arguments as a JSON array and answers the result,
 * GET /bridge/events streams changes as Server-Sent Events. Any other GET serves the built renderer from `root`
 * (out/renderer), so a browser loads a small, compressed app instead of the Vite dev server. Listens on 127.0.0.1
 * only. Every request is checked, the static files too: the Host (DNS rebinding), the Origin when sent, and a JSON
 * content type on POST, which a page on another site can only send after a CORS preflight that fails (we send no
 * CORS headers): so it cannot type into blocks (CSRF).
 *
 * `auth` is this host's bridge password and extra names (bridgeAuth.ts). With a password, /bridge answers only a
 * request that carries it (Authorization: Bearer, another Effort) or a signed-in browser's cookie, set by POST
 * /bridge/login; a page request without it gets the sign-in page. A name outside localhost and the tailnet is
 * answered only when a password is set.
 *
 * GET /bridge/info answers `info` (the Effort version) and the methods, for another Effort connecting to this host.
 * Such a client marks its requests (the x-effort-via header) and is answered from `own`: this host alone, where
 * `handlers` may also answer for the hosts this one is connected to.
 */
export function serveBridge<Event extends object>(
  all: Handlers,
  subscribeAll: (cb: (c: Event) => void) => () => void,
  maxBody = MAX_BODY_BYTES,
  root?: string,
  host: {
    info?: Record<string, unknown>;
    own?: { handlers: Handlers; subscribe: (cb: (c: Event) => void) => () => void };
    /** Extra named operations for the authenticated non-browser native peer only. */
    privateProjectPeer?: PrivateProjectPeer;
    auth?: () => { password: string | null; names: readonly string[] };
    pingMs?: number;
  } = {},
): Server {
  let failed = 0; // wrong passwords in a row
  let lockedUntil = 0;
  return createServer(async (req, res) => {
    const forwarded = host.own && req.headers["x-effort-via"] !== undefined;
    const handlers = forwarded ? host.own!.handlers : all;
    const subscribe = forwarded ? host.own!.subscribe : subscribeAll;
    const enc = encoding(req.headers["accept-encoding"]);
    const send = async (status: number, data: unknown) => {
      let out: Buffer = Buffer.from(JSON.stringify(data ?? null));
      const headers: Record<string, string> = { "content-type": "application/json", vary: "accept-encoding" };
      if (enc && out.length > COMPRESS_MIN) (out = await compress[enc](out, ZOPTS[enc])), (headers["content-encoding"] = enc);
      res.writeHead(status, headers);
      res.end(out);
    };
    const { password, names } = host.auth?.() ?? { password: null, names: [] };
    if (!allowedHost(req.headers.host, names)) return send(403, { error: "host not allowed" });
    if (!password && !allowedHost(req.headers.host))
      return send(403, { error: "This name is answered only with a bridge password: run `rex-effort serve --password show` on the host." });
    if (!allowedOrigin(req.headers.origin, undefined, req.headers.host, names)) return send(403, { error: "origin not allowed" });
    const path = (req.url ?? "").split("?")[0]!;
    const api = path === "/bridge" || path.startsWith("/bridge/");
    const signedIn = !password || authorized(req.headers, password);
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    // Node fetch also sends Sec-Fetch-Mode: cors. Browser Origin, cookies and other
    // Fetch Metadata do not authenticate the private native peer.
    const privatePeer = host.own && host.privateProjectPeer && password
      && req.headers["x-effort-via"] === "1" && passwordMatches(bearer, password)
      && req.headers.origin === undefined && req.headers.cookie === undefined
      && req.headers["sec-fetch-site"] === undefined && req.headers["sec-fetch-dest"] === undefined
      && req.headers["sec-fetch-user"] === undefined
      && (req.headers["sec-fetch-mode"] === undefined || req.headers["sec-fetch-mode"] === "cors")
      ? host.privateProjectPeer : undefined;
    const discovered = async () => [
      ...Object.keys(handlers).filter(name => !privateProjectMethods.some(method => method === name)),
      ...(privatePeer && await privatePeer.available() ? privateProjectMethods : []),
    ];
    if (req.method === "GET" && path === "/bridge/info")
      return send(200, { ...host.info, auth: !!password, methods: signedIn ? await discovered() : [] });
    if (req.method === "POST" && (path === "/bridge/login" || path === "/bridge/logout")) {
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return send(415, { error: "content-type must be application/json" });
      const cookie = (value: string, age: number) =>
        `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${(req.headers.origin ?? "").startsWith("https:") ? "; Secure" : ""}`;
      if (path === "/bridge/logout") return res.setHeader("set-cookie", cookie("", 0)), send(200, null);
      if (!password) return send(200, null);
      if (Date.now() < lockedUntil) return send(429, { error: "Too many wrong passwords. Try again in a minute." });
      let given: unknown;
      try {
        [given] = await body(req, 4096);
      } catch {
        return send(400, { error: "the password, as a JSON array of one string" });
      }
      if (!passwordMatches(given, password)) {
        if (++failed >= 10) (failed = 0), (lockedUntil = Date.now() + 60_000);
        return send(401, { error: "That password was not accepted." });
      }
      failed = 0;
      res.setHeader("set-cookie", cookie(sessionToken(password), 60 * 60 * 24 * 365));
      return send(200, null);
    }
    if (api && !signedIn) return send(401, { error: "This host asks for its bridge password.", auth: true });
    if (req.method === "GET" && path === "/bridge") return send(200, await discovered());
    if (req.method === "GET" && path === "/bridge/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": hi\n\n");
      const off = subscribe((c) => res.write(`data: ${JSON.stringify(c)}\n\n`));
      const ping = setInterval(() => {
        // A password set or changed since: the stream ends, and its client signs in again.
        if ((host.auth?.().password ?? null) !== password) return res.end();
        res.write(": ping\n\n"); // proxies close idle streams
      }, host.pingMs ?? 25_000);
      req.on("close", () => {
        off();
        clearInterval(ping);
      });
      return;
    }
    if (root && (req.method === "GET" || req.method === "HEAD") && !api) {
      // The app's page, not its assets: until signed in, the sign-in page stands in for it.
      const dest = header(req.headers["sec-fetch-dest"]);
      if (!signedIn && (await isAppPage(root, path, dest))) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
        return res.end(req.method === "HEAD" ? undefined : signInPage());
      }
      return serveStatic(res, root, path, enc, req.method === "HEAD", dest);
    }
    const name = path.startsWith("/bridge/") ? path.slice("/bridge/".length) : "";
    const privateMethod = privateProjectMethods.find(method => method === name);
    const handler = privateMethod
      ? req.method === "POST" && privatePeer && await privatePeer.available() ? privatePeer.handlers[privateMethod] : undefined
      : Object.hasOwn(handlers, name) ? handlers[name] : undefined;
    if (req.method !== "POST" || !handler) return send(404, { error: `no ${req.method} ${path}` });
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? ""))
      return send(415, { error: "content-type must be application/json" });
    try {
      const args = await body(req, maxBody);
      if (privateMethod && host.auth?.().password !== password)
        return send(401, { error: "This host asks for its bridge password.", auth: true });
      const out = await handler(...args);
      send(out === PENDING ? 202 : 200, out === PENDING ? null : out);
    } catch (e: any) {
      if (e instanceof TooLarge) {
        res.setHeader("connection", "close"); // the rest of the body is not read
        return send(413, { error: `request body over ${maxBody} bytes` });
      }
      // A stale or mistyped link (a session or block that is not here) is not a server failure.
      if (isNotFound(e)) return send(404, { error: e?.message ?? String(e), code: "not_found" });
      // This host's engine is starting, stopped or without Rex: say which, so every screen can show the cause.
      if (isHostUnavailable(e)) return send(503, { error: e.message, code: e.code });
      if (isBadRequest(e)) return send(400, { error: e?.message ?? String(e), code: "invalid_request" });
      send(500, { error: e?.message ?? String(e) });
    }
  });
}

const header = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function serveStatic(res: ServerResponse, root: string, path: string, enc: "br" | "gzip" | undefined, head: boolean, dest?: string) {
  const file = await staticFile(root, path, dest);
  const size = file ? await stat(file).then((s) => s.size, () => -1) : -1;
  if (!file || size < 0) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    return res.end("not found");
  }
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  const html = file.endsWith(".html");
  const headers: Record<string, string> = {
    "content-type": type,
    vary: "accept-encoding",
    // Vite names assets by content hash: they never change. Anything else (index.html) is checked every load.
    "cache-control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    "x-content-type-options": "nosniff",
  };
  // The build's URLs are relative (./assets/..., for Electron's file://); at /local/<Effort>/<block> they must
  // resolve from the root.
  const body = html ? Buffer.from((await readFile(file, "utf8")).replace("<head>", '<head>\n    <base href="/" />')) : null;
  const length = body ? body.length : size;
  const zip = enc && length > COMPRESS_MIN && /^(text\/|application\/(json|wasm)|image\/svg)/.test(type) ? enc : undefined;
  if (zip) headers["content-encoding"] = zip;
  else headers["content-length"] = String(length);
  res.writeHead(200, headers);
  if (head) return res.end();
  const z = zip === "br" ? createBrotliCompress(ZOPTS.br) : zip === "gzip" ? createGzip(ZOPTS.gzip) : undefined;
  if (body) return z ? (z.pipe(res), z.end(body)) : res.end(body);
  const src = createReadStream(file);
  src.on("error", () => res.destroy());
  (z ? src.pipe(z) : src).pipe(res);
}
