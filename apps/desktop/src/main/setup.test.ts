import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { githubAuthenticated, githubItems, toolItem, harnessItems, type RunProbe } from "./setup.ts";
import { setupMissing } from "../../../../engine/node/src/shared/setup.ts";
import { publicHandlers } from "../../../../packages/gateway/src/bridgePolicy.ts";
import { trustedCredentialFrame } from "./setupBoundary.ts";

test("GitHub exit zero with active-account error is not authenticated", async () => {
  const payload = {hosts:{"github.com":[{active:true,state:"error",error:"SECRET"},{active:false,state:"success"}]}};
  assert.equal(githubAuthenticated({code:0,out:JSON.stringify(payload)},"github.com"),false);
  const calls: string[][] = [];
  const run: RunProbe = async (_cmd,args) => {calls.push(args); return args[0]==="--version"?{code:0,out:"gh version 1.2.3"}:{code:0,out:JSON.stringify(payload)};};
  const result = await githubItems(run,"github.com");
  assert.equal(result[1].state,"attention");
  assert.equal(JSON.stringify(result).includes("SECRET"),false);
  assert(calls[1].includes("--no-refresh"));
  assert(!calls.flat().includes("--show-token"));
});
test("API identity failure does not claim GitHub access; success does not claim repository permissions",async()=>{
  const run: RunProbe = async (_cmd,args)=>({code:0,out:args[0]==="--version"?"gh version 1.2.3":args[0]==="auth"?JSON.stringify({hosts:{"github.com":[{active:true,state:"success"}]}}):"123\n"});
  assert.equal((await githubItems(run,"github.com"))[1].state,"ready");
  assert.match((await githubItems(run,"github.com"))[1].detail,/permissions are not checked/);
  const bad: RunProbe = (cmd,args)=>args[0]==="api"?Promise.resolve({code:1,out:"SECRET"}):run(cmd,args);
  assert.equal((await githubItems(bad,"github.com"))[1].state,"attention");
});
test("missing and hung tools remain non-ready and optional Linear does not block",async()=>{
  const missing=await toolItem("rex","Rex","rex",async()=>({code:null,out:"SECRET",missing:true}));
  const hung=await toolItem("gh","GitHub","gh",async()=>({code:null,out:"SECRET"}));
  assert.equal(missing.state,"missing");assert.equal(hung.state,"unknown");
  assert.equal(setupMissing([missing,hung,{id:"linear",label:"Linear",state:"optional",detail:"",required:false}]),2);
  assert(!JSON.stringify([missing,hung]).includes("SECRET"));
});
test("custom harness is unknown without executing it; missing standard harness preserves other results",async()=>{
  let calls=0;const run:RunProbe=async()=>{calls++;return {code:null,out:"",missing:true}};
  const conf={default:"p",profiles:{p:{agent:"wrapper"}},agents:{wrapper:{kind:"codex",cmd:"my-wrapper"}}};
  assert.equal((await harnessItems(run,conf))[0].state,"unknown");assert.equal(calls,0);
  const home=mkdtempSync(join(tmpdir(),"setup-harness-"));
  try {
    conf.agents.wrapper.cmd="codex --flag";
    const rows=await harnessItems(run,conf,home);
    assert.equal(rows[0].state,"missing");assert.equal(rows[1].state,"unknown");assert.equal(rows[2].state,"missing");
  } finally {rmSync(home,{recursive:true,force:true})}
});
test("credential writes excluded from public discovery/execution; IPC requires trusted main frame",()=>{
  const write=()=>{throw Error("must not run")};
  const handlers=publicHandlers({setupStatus:()=>({}),saveLinearKey:write,removeLinearKey:write,openSetupTerminal:write});
  assert.deepEqual(Object.keys(handlers),["setupStatus"]);
  assert(!Object.hasOwn(handlers,"saveLinearKey"));assert(!Object.hasOwn(handlers,"removeLinearKey"));
  const main={}; const own="file:///app/renderer/index.html";
  assert(trustedCredentialFrame(main,main,own+"#/settings/setup",own));
  assert(!trustedCredentialFrame({},main,own,own));
  assert(!trustedCredentialFrame(main,main,"https://evil.example",own));
  assert(!trustedCredentialFrame(null,null,own,own));
});
test("Rex uses its version subcommand and returns only parsed version evidence",async()=>{
  let args:string[]=[];
  const result=await toolItem("rex","Rex installed","rex",async(_cmd,a)=>{args=a;return {code:0,out:"rex 1.0.1\nSECRET-OTHER-OUTPUT"}});
  assert.deepEqual(args,["version"]);assert.equal(result.state,"ready");assert.equal(result.evidence,"v1.0.1");
  assert(!JSON.stringify(result).includes("SECRET"));
  assert.equal((await toolItem("rex","Rex","rex",async()=>({code:0,out:"unsupported output"}))).state,"unknown");
});
test("Claude and its auth/plugin are optional and complete rows include evidence",async()=>{
  const home=mkdtempSync(join(tmpdir(),"setup-optional-"));
  const conf={default:"p",profiles:{p:{agent:"claude"}},agents:{claude:{kind:"claude",cmd:"claude --flag"}}};
  try {
    const items=await harnessItems(async(_cmd,args)=>({code:0,out:args[0]==="--version"?"2.1.0 (Claude Code)":'{"loggedIn":true}'}),conf,home);
    assert(items.every(i=>!i.required));
    assert.equal(items[0].evidence,"v2.1.0");assert.equal(items[1].evidence,"CLI sign-in verified");
    assert.equal(setupMissing(items),0);
  } finally {rmSync(home,{recursive:true,force:true})}
});
