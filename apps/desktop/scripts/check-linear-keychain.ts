// Explicit native adapter proof, isolated synthetic credentials only; never changes default/search-list keychains.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { keychainStore, security } from "../../../engine/node/src/node/linearCredential.ts";
assert.equal(process.platform,"darwin","Native Keychain proof requires macOS");
const dir=mkdtempSync(join(tmpdir(),"effort-keychain-proof-"));
const path=join(dir,"synthetic.keychain-db"), password=randomBytes(24).toString("hex");
try {
  await security(["-i"],`create-keychain -p ${password} ${path}\nunlock-keychain -p ${password} ${path}\n`);
  const store=keychainStore(path,"isolated-synthetic-proof");
  assert.equal((await store.read()).state,"absent");
  for (const phase of ["create","update"]) {
    const key="synthetic-"+randomBytes(24).toString("hex");
    await store.write(key);
    const actual=await store.read();
    assert(actual.state==="saved" && actual.key===key);
    console.log(`${phase}: exact readback passed (secret omitted)`);
  }
  await store.remove();await store.remove();
  assert.equal((await store.read()).state,"absent");
  console.log("remove: absent; repeated removal idempotent");
} finally {
  await security(["delete-keychain",path]);
  rmSync(dir,{recursive:true,force:true});
}
