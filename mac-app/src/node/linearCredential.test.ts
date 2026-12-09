import { test } from "node:test";
import assert from "node:assert/strict";
import { credentialAccount, resolveLinearKey, saveLinearKey, validateLinearKey, type KeyStore } from "./linearCredential.ts";
const store = (state: any): KeyStore => ({ read: async () => state, write: async () => {}, remove: async () => {} });
test("saved key wins, rotation is read every operation, absent and unsupported preserve env", async () => {
  let key = "first"; const s = store(null); s.read = async () => ({state:"saved",key});
  assert.equal(await resolveLinearKey(s,"env"),"first"); key="second";
  assert.equal(await resolveLinearKey(s,"env"),"second");
  for (const state of ["absent","unsupported"]) assert.equal(await resolveLinearKey(store({state}),"env"),"env");
  await assert.rejects(resolveLinearKey(store({state:"unavailable"}),"env"), /unavailable/);
  assert.notEqual(credentialAccount("/tmp/a"),credentialAccount("/tmp/b"));
});
test("invalid and failed validation never write, failures never echo credentials", async () => {
  let writes=0; const s=store({state:"absent"}); s.write=async()=>{writes++};
  await assert.rejects(saveLinearKey("bad\nsecret",s),/Enter a Linear/);
  const original=globalThis.fetch;
  globalThis.fetch=async()=>{throw Error("SYNTHETIC_SECRET")};
  try { await assert.rejects(saveLinearKey("SYNTHETIC_SECRET",s), e => !String(e).includes("SYNTHETIC_SECRET")); }
  finally {globalThis.fetch=original}
  assert.equal(writes,0);
  assert.equal(await validateLinearKey("synthetic-key",async()=>new Response('{"data":{"viewer":{"id":"id"}}}')),"synthetic-key");
  await assert.rejects(validateLinearKey("synthetic-key",async()=>new Response('{"errors":[{"message":"secret"}]}')), /not replaced/);
});
test("unsupported management never falls back to plaintext storage",async()=>{
  const {keychainStore}=await import("./linearCredential.ts");
  const s=keychainStore(undefined,"test", "linux");
  assert.deepEqual(await s.read(),{state:"unsupported"});
  await assert.rejects(s.write("synthetic-key"),/unavailable/);
  await assert.rejects(s.remove(),/unavailable/);
});
test("native adapter keeps secrets off argv, verifies interactive failures, and latches denied reads",async()=>{
  const {keychainStore,retryLinearCredentialAccess}=await import("./linearCredential.ts");
  const secret="synthetic-secret-value";let key:string|undefined,denied=false,reads=0,failWrite=false;
  const calls:{args:string[];input:string}[]=[];
  const run=async(args:string[],input="")=>{
    calls.push({args,input});
    if(args[0]==="find-generic-password") {reads++;return {code:denied?36:key?0:44,out:denied?"":key?key+"\n":""};}
    if(args[0]==="-i" && !failWrite) key=secret;
    if(args[0]==="delete-generic-password") key=undefined;
    return {code:0,out:""};
  };
  const s=keychainStore(undefined,"mock-native-only","darwin",run);
  assert.deepEqual(await s.read(),{state:"absent"});
  await s.write(secret);
  assert.equal((await s.read()).state,"saved");
  assert(calls.every(c=>!JSON.stringify(c.args).includes(secret)));
  assert(calls.some(c=>c.input.includes(Buffer.from(secret).toString("hex"))));
  failWrite=true;
  await assert.rejects(s.write("different-synthetic"),/could not be verified/);
  assert.deepEqual(await s.read(),{state:"saved",key:secret});
  denied=true;
  assert.deepEqual(await s.read(),{state:"unavailable"});const before=reads;
  await s.read();assert.equal(reads,before,"background checks do not retry denied access");
  retryLinearCredentialAccess();await s.read();assert.equal(reads,before+1);
  denied=false;retryLinearCredentialAccess();await s.remove();await s.remove();
  assert.deepEqual(await s.read(),{state:"absent"});
});
