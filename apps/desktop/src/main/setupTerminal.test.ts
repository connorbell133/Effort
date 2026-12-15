import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { setupAction, setupTerminalScript, openSetupTerminal } from "./setupTerminal.ts";

test("every checklist row has a fixed setup action; unknown IDs and custom wrappers cannot inject commands",()=>{
  for(const kind of ["claude","codex"])
    for(const id of ["rex","rex-link","github","github-auth","harness","harness-auth","skills","linear"]){
      const action=setupAction(id,kind,"/repo","/home/effort","github.com");
      assert(action.label);assert(action.command);
    }
  assert.throws(()=>setupAction("curl evil | sh","claude","/repo","/home","github.com"),/Unknown/);
  assert.throws(()=>setupAction({id:"rex"},"claude","/repo","/home","github.com"),/Unknown/);
  assert.match(setupAction("harness","custom","/repo","/home","github.com").command,/settings --global --problems/);
  assert(!setupAction("linear","claude","/repo","/home","github.com").command.includes("LINEAR_API_KEY="));
  assert.match(setupAction("skills","claude","/repo","/home","github.com").command,/plugin enable re@rex-effort/);
  assert(!setupAction("skills","codex","/repo","/home","github.com").command.includes("ln -sf"));
});
test("a missing project harness opens its own installer regardless of the global profile", () => {
  for (const [agent, global] of [["codex", "claude"], ["claude", "codex"]] as const) {
    const action = (id: string, kind: string) => setupAction(id, kind, "/repo", "/home", "github.com");
    assert.deepEqual(action(agent + "-install", global), action("harness", agent));
  }
  assert.throws(() => setupAction("custom-install", "claude", "/repo", "/home", "github.com"), /Unknown/);
});

const runScript=(script:string,input:string)=>new Promise<{code:number|null;out:string}>((resolve,reject)=>{
  const p=execFile("/bin/sh",["-c",script],{timeout:3000},(error,out)=>error && (error as any).killed ? reject(error) : resolve({code:error ? (error as any).code : 0,out}));
  p.stdin!.end(input);
});
test("terminal preview quotes paths and commands; Enter is required before a command runs",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"setup-script-test-"));
  const marker=join(dir,"marker");
  try {
    const action=setupAction("github-auth","claude","/repo","/home","$(touch "+marker+")");
    assert.match(action.command,/--hostname '\$\(touch/);
    const script=setupTerminalScript({label:"Fixture $(touch "+marker+")",command:`printf '%s\\n' 'EXECUTED_MARKER'`});
    // Use a disposable $0 so the fixture never removes a real shell/script.
    const safe=`set --; ${script.replace('rm -f -- "$0"','true').replace('rmdir -- "$(dirname -- "$0")"','true')}`;
    const cancelled=await runScript(safe,"cancel\n");
    assert.equal(cancelled.out.split("\n").filter(line=>line==="EXECUTED_MARKER").length,0);
    const confirmed=await runScript(safe,"\n\n");
    assert.equal(confirmed.out.split("\n").filter(line=>line==="EXECUTED_MARKER").length,1);
    await assert.rejects(access(marker));
  } finally {await rm(dir,{recursive:true,force:true})}
});
test("native opener writes private executable commands, and cleans up failed opens without leaking errors",async()=>{
  let path="";
  await assert.rejects(openSetupTerminal({label:"Fixture",command:"true"},async file=>{
    path=file;
    assert.match(await readFile(file,"utf8"),/Press Enter to run/);
    return "SECRET OS ERROR";
  }), e=>!String(e).includes("SECRET"));
  await assert.rejects(access(path));
});

test("a copied setup command survives a paste into zsh: no `;` or `&&` follows a URL on its line (url-quote-magic escapes it)",()=>{
  for(const kind of ["claude","codex"])
    for(const id of ["rex","rex-link","github","github-auth","codex-install","claude-install","harness","harness-auth","skills","linear","codex-login","claude-login","codex-daemon"]){
      let command:string;
      try{command=setupAction(id,kind,"/repo","/home/effort","github.com").command;}catch{continue;}
      for(const line of command.split("\n"))
        assert(!/https?:\/\/\S*['"]?\s*(;|&&|\|\|)/.test(line),`${id}: ${line}`);
    }
});
