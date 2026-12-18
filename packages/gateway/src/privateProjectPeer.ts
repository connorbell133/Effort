// The authenticated native peer's Add Project surface. These methods do not belong to
// the browser or the routed desktop bridge. They call only the selected local engine.
import { posix } from "node:path";
import type { OwnerLink, ProvisioningReceipt } from "@effort/client-ts";
import { BadRequest } from "./badRequest.ts";

export const privateProjectMethods = [
  "privateProjectInspect", "privateProjectLeadOpen", "privateProvisioningLookup",
] as const;
type PrivateProjectMethod = (typeof privateProjectMethods)[number];
type ProjectOwner = Pick<OwnerLink, "runtime" | "version" | "operations" | "assertCurrent" | "requestEngine">;

export type PrivateProjectPeer = {
  available(): Promise<boolean>;
  handlers: Record<PrivateProjectMethod, (...args: unknown[]) => Promise<unknown>>;
};

function exactObject(args: unknown[], keys: readonly string[]): Record<string, unknown> {
  const value = args[0];
  if (args.length !== 1 || value === null || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key)))
    throw new BadRequest("Choose the exact private project operation's arguments.");
  return value as Record<string, unknown>;
}

function absoluteFolder(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && !value.includes("\0")
    && posix.resolve(value) === value;
}

function checkoutSelection(value: Record<string, unknown>) {
  if (value.host !== "local" || !absoluteFolder(value.checkout))
    throw new BadRequest("Choose a checkout on the selected project owner.");
  return { host: "local" as const, checkout: value.checkout };
}

function requestId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value))
    throw new BadRequest("Choose the exact launch request ID.");
  return value;
}

function projectKey(value: unknown): string {
  if (typeof value === "string") {
    try {
      const key: unknown = JSON.parse(value);
      if (Array.isArray(key) && key.length === 2 && key[0] === "local"
        && absoluteFolder(key[1]) && JSON.stringify(key) === value) return value;
    } catch { /* An invalid key cannot select a project. */ }
  }
  throw new BadRequest("Inspect the selected owner's project before launching its lead.");
}

function checkedReceipt(receipt: ProvisioningReceipt, id: string): ProvisioningReceipt {
  if (receipt.operation !== "project.lead.open" || receipt.requestId !== id
    || (receipt.phase === "complete" && receipt.effort.host !== "local"))
    throw Error("The owner did not return the exact project lead receipt.");
  return receipt;
}

/** Bind every call to a negotiated, currently identified owner link. No helper fallback or replay. */
export function privateProjectPeer(owner: () => Promise<ProjectOwner>): PrivateProjectPeer {
  const current = async () => {
    const link = await owner();
    link.assertCurrent();
    if (link.runtime !== "typescript" || link.version !== 1
      || !["project.inspect", "project.lead.open", "provisioning.lookup"].every(op => link.operations.includes(op)))
      throw Error("The selected owner does not advertise private project lead provisioning.");
    return link;
  };
  return {
    async available() {
      try { await current(); return true; } catch { return false; }
    },
    handlers: {
      async privateProjectInspect(...args) {
        const selection = checkoutSelection(exactObject(args, ["host", "checkout"]));
        const link = await current();
        const project = await link.requestEngine("project.inspect", selection);
        link.assertCurrent();
        // The engine owns the canonical root and selected realpath (including symlinks).
        if (project.host !== "local" || !absoluteFolder(project.root) || !absoluteFolder(project.selected)
          || project.key !== JSON.stringify(["local", project.root]) || (project.known && project.known.host !== "local"))
          throw Error("The owner did not return the inspected local project.");
        return project;
      },
      async privateProjectLeadOpen(...args) {
        const value = exactObject(args, ["host", "checkout", "expectedProject", "requestId"]);
        const selection = checkoutSelection(value);
        const id = requestId(value.requestId);
        const expectedProject = projectKey(value.expectedProject);
        const link = await current();
        const receipt = await link.requestEngine("project.lead.open", {
          ...selection, requestId: id, expectedProject,
        }); // The SDK already uses its provisioning reply deadline.
        link.assertCurrent();
        return checkedReceipt(receipt, id);
      },
      async privateProvisioningLookup(...args) {
        const id = requestId(exactObject(args, ["requestId"]).requestId);
        const link = await current();
        const receipt = await link.requestEngine("provisioning.lookup", { requestId: id });
        link.assertCurrent();
        if (!receipt) return null;
        if (receipt.requestId !== id) throw Error("The owner did not return the exact project lead receipt.");
        // The private Add Project lookup must not expose other provisioning outcomes.
        return receipt.operation === "project.lead.open" ? checkedReceipt(receipt, id) : null;
      },
    },
  };
}
