// Device-local adapter for native user actions. The peer relay and browser never call this module.
const OP = "hosts.routes.set";

const messages = {
  invalid_action: "Choose a connection action and a valid connection name.",
  invalid_url: "Enter an HTTP or HTTPS connection address with no path or credentials.",
  invalid_password: "Enter the host's bridge password or choose to forget it.",
  stale_connection: "This connection changed. Refresh the list and try again.",
  owner_unavailable: "The local Effort owner cannot save connections. Reconnect or update Effort.",
  settings_unavailable: "Could not read saved connections.",
  password_rejected: "The host did not accept these password settings.",
  route_save_failed: "Could not save the connection address.",
  password_save_failed: "Could not save the connection password.",
  save_unconfirmed: "Could not confirm the connection change. Refresh the list before trying again.",
};

const failure = code => Object.assign(new Error(messages[code]), { code });
const own = (record, name) => Object.hasOwn(record, name) ? record[name] : undefined;
const list = routes => Array.from(routes, ([name, url]) => ({ name, url }));

/**
 * Construct once per local owner and credential store. Supply the local SDK client, the gateway's
 * validation and settings helpers, and hostPasswords(). Only native action handlers call apply.
 * Password is passed separately: undefined keeps it, null forgets it, and a string replaces it.
 * The result gives the current routes and the one relay to reconcile (null for a no-op).
 */
export function createConnectionControls({
  localClient, readRoutingSettings, validHostName, parseHosts, checkHostUrl, checkPassword, passwords,
}) {
  let pending = Promise.resolve();

  function readRoutes() {
    try {
      const raw = readRoutingSettings().hosts;
      if (raw !== undefined && (!raw || typeof raw !== "object" || Array.isArray(raw))) throw failure("settings_unavailable");
      const problems = [];
      const routes = parseHosts(raw, problems);
      if (problems.length) throw failure("settings_unavailable");
      return new Map(routes.map(({ name, url }) => [name, url]));
    } catch {
      throw failure("settings_unavailable");
    }
  }

  function readPasswords() {
    try {
      return passwords.readStrict();
    } catch {
      throw failure("settings_unavailable");
    }
  }

  async function saveRoute(owner, routes, name, url) {
    if (url === undefined) routes.delete(name);
    else routes.set(name, url);

    let saveError;
    try {
      const receipt = await owner.requestEngine(OP, { routes: list(routes) });
      if (receipt?.ok !== true) throw failure("save_unconfirmed");
    } catch (error) {
      saveError = error;
    }
    // A definitive refusal never authorizes a password change, even if another writer
    // independently saved the same address.
    if (saveError && !saveError.afterDispatch && saveError.code !== "save_unconfirmed") {
      throw failure("route_save_failed");
    }

    // A matching observation can confirm a lost reply. An unchanged address after a lost reply
    // may still change later. Never replay the captured list or treat that observation as a refusal.
    let saved;
    try {
      saved = readRoutes();
    } catch {
      throw failure("save_unconfirmed");
    }
    if (saved.get(name) === url) return saved;
    throw failure("save_unconfirmed");
  }

  async function apply({ kind, name, url, expectedUrl }, password) {
    if (!["add", "edit", "remove"].includes(kind) || !validHostName(name)
        || (kind === "add" ? expectedUrl !== undefined : typeof expectedUrl !== "string")
        || (kind === "remove" && password !== undefined)) throw failure("invalid_action");

    let address;
    if (kind !== "remove") {
      try {
        address = checkHostUrl(url);
      } catch {
        throw failure("invalid_url");
      }
      if (password !== undefined && password !== null && (typeof password !== "string" || !password.trim())) {
        throw failure("invalid_password");
      }
    }

    let owner;
    try {
      owner = await localClient.ownerLink(AbortSignal.timeout(10_000));
      if (!owner.operations.includes(OP)) throw failure("owner_unavailable");
    } catch {
      throw failure("owner_unavailable");
    }

    if (readRoutes().get(name) !== expectedUrl) throw failure("stale_connection");
    const previousPassword = own(readPasswords(), name);
    const nextPassword = kind === "remove" || password === null ? undefined : password?.trim() ?? previousPassword;
    if (kind !== "remove") {
      try {
        await checkPassword(name, address, nextPassword, fetch);
      } catch {
        throw failure("password_rejected");
      }
    }

    // Validation can wait on the peer. Merge the edit into the latest list, and fail if the
    // selected connection or its saved password changed while the action was being validated.
    let routes = readRoutes();
    if (routes.get(name) !== expectedUrl || own(readPasswords(), name) !== previousPassword) {
      throw failure("stale_connection");
    }
    try {
      owner.assertCurrent();
    } catch {
      throw failure("owner_unavailable");
    }
    const routeChanged = address !== expectedUrl;
    const passwordChanged = nextPassword !== previousPassword;
    if (routeChanged) routes = await saveRoute(owner, routes, name, address);
    if (passwordChanged) {
      let current;
      try {
        current = readPasswords();
      } catch {
        throw failure("save_unconfirmed");
      }
      if (own(current, name) !== previousPassword) throw failure("save_unconfirmed");
      const next = { ...current, [name]: nextPassword };
      if (nextPassword === undefined) delete next[name];
      try {
        await passwords.save(next);
      } catch {
        let observed;
        try {
          observed = own(readPasswords(), name);
          routes = readRoutes();
        } catch {
          throw failure("save_unconfirmed");
        }
        if (routes.get(name) !== address) throw failure("save_unconfirmed");
        if (observed !== nextPassword) {
          if (observed !== previousPassword) throw failure("save_unconfirmed");
          if (routeChanged) {
            try {
              await saveRoute(owner, routes, name, expectedUrl);
            } catch {
              throw failure("save_unconfirmed");
            }
          }
          throw failure("password_save_failed");
        }
      }
    }
    try {
      routes = readRoutes();
    } catch {
      throw failure("save_unconfirmed");
    }
    if (routes.get(name) !== address) throw failure("save_unconfirmed");
    return { changedHost: routeChanged || passwordChanged ? name : null, routes: list(routes) };
  }

  return {
    apply(action, password) {
      const snapshot = { ...action };
      const result = pending.then(() => apply(snapshot, password));
      pending = result.then(() => {}, () => {});
      return result;
    },
  };
}
