import { keychainStore, validateLinearKey, type KeyStore } from "./linearKeychain.ts";

export type LinearSource = "saved" | "environment" | "none" | "unavailable";
export type LinearIdentity = "ready" | "attention" | "unknown" | "optional";

// Both desktop and the private native helper use this exact projection. Only
// local source/readiness leaves the credential boundary.
export async function readLinearSetup(store: KeyStore = keychainStore(), identity = fetch, inherited = process.env.LINEAR_API_KEY) {
  const stored = await store.read();
  const source: LinearSource = stored.state === "saved" ? "saved" : stored.state === "unavailable" ? "unavailable" : inherited ? "environment" : "none";
  let state: LinearIdentity = "optional";
  let detail = "Optional for local briefs and non-Linear work. No key configured.";
  if (source === "unavailable") {
    state = "unknown";
    detail = "Keychain access unavailable. Unlock or allow access, then check again.";
  } else if (source !== "none") {
    try {
      await validateLinearKey(stored.state === "saved" ? stored.key : inherited, identity);
      state = "ready";
      detail = `${source === "saved" ? "Saved Keychain" : "Inherited environment"} key validated. Project access is not checked.`;
    } catch {
      state = "attention";
      detail = "Linear identity check failed. Check the key and connection; previous saved key is unchanged.";
    }
  }
  return { source, state, detail };
}
