// Who may use this host's bridge: its password (none: anyone who can reach it, as on a tailnet), and the names
// besides localhost and the tailnet it answers at (burst.json `bridgeNames`), which need the password.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { effortHome } from "../../../../engine/node/src/adapters/effortPaths.ts";

export const SESSION_COOKIE = "effort_session";
export const passwordFile = (home = effortHome()) => join(home, "bridge-password");

/** The bridge's password: REX_EFFORT_BRIDGE_PASSWORD (a container is given it), else the file; null: none set. */
export function readPassword(file = passwordFile(), env = process.env.REX_EFFORT_BRIDGE_PASSWORD): string | null {
  if (env?.trim()) return env.trim();
  try {
    return readFileSync(file, "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** A new random password in `file`, readable by its owner only. */
export function createPassword(file = passwordFile()): string {
  const password = randomBytes(24).toString("base64url");
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true }); // a new file, so the mode is ours
  writeFileSync(file, password + "\n", { mode: 0o600 });
  return password;
}

export const removePassword = (file = passwordFile()) => rmSync(file, { force: true });

const digest = (s: string) => createHash("sha256").update(s).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));
/** What a signed-in browser's cookie holds: derived from the password, so a new password signs every browser out. */
export const sessionToken = (password: string) => createHash("sha256").update(`effort-session:${password}`).digest("hex");
export const passwordMatches = (given: unknown, password: string) => typeof given === "string" && same(given, password);

/** A request that carries the password (another Effort: Authorization) or a signed-in browser's cookie. */
export function authorized(headers: { authorization?: string; cookie?: string }, password: string): boolean {
  const bearer = /^Bearer (.+)$/.exec(headers.authorization ?? "")?.[1];
  if (bearer !== undefined) return same(bearer, password);
  const cookie = (headers.cookie ?? "").split(";").map((c) => c.trim().split("=")).find(([k]) => k === SESSION_COOKIE)?.[1];
  return cookie !== undefined && same(cookie, sessionToken(password));
}

/** burst.json `bridgeNames` as host names: `effort.example.com`, or `*.example.com` for every name under it. */
export function bridgeNames(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((n): n is string => typeof n === "string" && /^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(n)).map((n) => n.toLowerCase()) : [];
}

/** Read again when the file changes, not on every request. */
export function watchedPassword(file = passwordFile()): () => string | null {
  let seen = -1;
  let value: string | null = null;
  return () => {
    if (process.env.REX_EFFORT_BRIDGE_PASSWORD?.trim()) return readPassword(file);
    const at = existsSync(file) ? statSync(file).mtimeMs : 0;
    if (at !== seen) (seen = at), (value = at ? readPassword(file, "") : null);
    return value;
  };
}

/** The sign-in page a browser gets in place of the app until it has the cookie. No script from the app runs before it. */
export const signInPage = (title = "Effort") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Sign in · ${title}</title>
<style>
  :root { color-scheme: light dark; font: 16px/1.5 system-ui, -apple-system, sans-serif; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: Canvas; color: CanvasText; }
  form { width: min(22rem, calc(100vw - 3rem)); display: grid; gap: 0.75rem; }
  h1 { font-size: 1.25rem; margin: 0; }
  p { margin: 0; font-size: 0.875rem; opacity: 0.75; }
  label { font-size: 0.8125rem; font-weight: 600; }
  input, button { font: inherit; padding: 0.55rem 0.7rem; border-radius: 0.5rem; border: 1px solid color-mix(in srgb, CanvasText 25%, transparent); }
  input { background: Canvas; color: CanvasText; }
  button { background: CanvasText; color: Canvas; font-weight: 600; cursor: pointer; }
  button:disabled { opacity: 0.6; cursor: default; }
  #note { color: #c62828; min-height: 1.3rem; opacity: 1; }
  @media (prefers-color-scheme: dark) { #note { color: #ff8a80; } }
</style></head>
<body><form id="f">
  <h1>Sign in to ${title}</h1>
  <p>This host asks for its bridge password. On the host, <code>rex-effort serve --password show</code> prints it.</p>
  <label for="p">Password</label>
  <input id="p" name="password" type="password" autocomplete="current-password" required autofocus />
  <button id="b" type="submit">Sign in</button>
  <p id="note" role="alert"></p>
</form>
<script>
  const f = document.getElementById("f"), b = document.getElementById("b"), note = document.getElementById("note");
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    b.disabled = true; note.textContent = "";
    try {
      const r = await fetch("/bridge/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([document.getElementById("p").value]) });
      if (r.ok) return location.reload();
      note.textContent = (await r.json().catch(() => null))?.error ?? "Sign-in failed (HTTP " + r.status + ").";
    } catch { note.textContent = "The host did not answer."; }
    b.disabled = false;
  });
</script></body></html>
`;
