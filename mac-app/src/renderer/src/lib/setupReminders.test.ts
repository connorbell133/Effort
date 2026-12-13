import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { SetupItem, SetupSnapshot } from "../../../../../engine/node/src/shared/setup.ts";
import { setupIssues, setupMissing, setupPresentation, setupProgress, setupGuideNeedsAttention } from "../../../../../engine/node/src/shared/setup.ts";
import { sharedLoad } from "../../../../../engine/node/src/shared/sharedLoad.ts";
import { isSetupReminderDismissed, setSetupReminderDismissed, setupReminderKey, setupRemindersVersion, subscribeSetupReminders } from "./setupReminders.store.ts";

const claude: SetupItem = {id:"harness-auth",label:"claude authentication",state:"unknown",required:false,detail:"Sign in if using Claude",action:{label:"Sign in to Claude",command:"claude auth login"}};
const rex: SetupItem = {id:"rex-link",label:"Rex link",state:"unknown",required:true,detail:"Disconnected"};

function storage(t: TestContext) {
  const stored = new Map<string,string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{
    getItem:(key:string)=>stored.get(key) ?? null,
    setItem:(key:string,value:string)=>stored.set(key,value),
    removeItem:(key:string)=>stored.delete(key),
  }});
  t.after(()=>{if(previous) Object.defineProperty(globalThis,"localStorage",previous); else Reflect.deleteProperty(globalThis,"localStorage");});
  return stored;
}

test("optional reminder preference persists across fresh snapshots, protects required rows and restores", t=>{
  const stored = storage(t);
  let notified = 0;
  const initial = setupRemindersVersion();
  const off = subscribeSetupReminders(()=>notified++);
  t.after(off);
  const original = structuredClone(claude);
  setSetupReminderDismissed(claude,true);
  assert.equal(isSetupReminderDismissed(structuredClone(claude)),true);
  assert.deepEqual(claude,original,"dismissal changes no status, proof or action");
  assert.notEqual(setupPresentation(claude).tone,"success");
  assert.deepEqual(setupIssues([claude]),[claude],"raw issues still include hidden optional checks");
  stored.set(setupReminderKey(rex),"1"); // Forged preferences cannot hide a required item.
  assert.equal(isSetupReminderDismissed(rex),false);
  setSetupReminderDismissed(rex,true);
  assert.equal(setupRemindersVersion(),initial+1);
  const codex = {...claude,label:"codex authentication",action:{label:"Sign in to Codex",command:"codex login"}};
  assert.equal(isSetupReminderDismissed(codex),false);
  assert.equal(isSetupReminderDismissed({...claude,action:codex.action}),false,"same profile label with a different harness action is a different target");
  assert.equal(isSetupReminderDismissed({...claude,state:"ready",evidence:"Identity verified"}),true,"rechecks do not reset preference");
  setSetupReminderDismissed(claude,false);
  assert.equal(isSetupReminderDismissed(claude),false);
  assert.equal(stored.has(setupReminderKey(claude)),false);
  stored.set(setupReminderKey(claude),"1"); // Reload consults storage, not a module-only cache.
  assert.equal(isSetupReminderDismissed(claude),true);
  assert.equal(notified,2);
  off();
  setSetupReminderDismissed(claude,false);
  assert.equal(notified,2);
});

test("dismissed optional leaves guide workload without becoming complete, including retained loading/error progress", async t=>{
  storage(t);
  const ready = Array.from({length:7},(_,i)=>({...rex,id:String(i),state:"ready" as const,evidence:"Verified"}));
  const snapshot:SetupSnapshot={checkedAt:new Date().toISOString(),items:[...ready,claude],canManageLinearKey:false,canOpenSetupTerminal:false,linearSource:"none",engineRefreshPending:false};
  setSetupReminderDismissed(claude,true);
  assert.deepEqual(setupProgress(snapshot,null,false,false,isSetupReminderDismissed),{complete:7,total:7,status:""},"hidden optional must leave the denominator, not count as success");
  assert.equal(setupProgress(snapshot,null,false,false,()=>true).total,7,"even forged dismissal of every ID cannot exclude required items");
  assert.equal(setupMissing([rex,claude]),1);
  assert.deepEqual(setupIssues([rex,claude],isSetupReminderDismissed),[rex]);
  assert.deepEqual(setupIssues([rex,claude],()=>true),[rex],"required rows survive forged dismissal callbacks");
  let resolve!:(s:SetupSnapshot)=>void;
  let reject!:(e:Error)=>void;
  const store=sharedLoad(()=>new Promise<SetupSnapshot>((yes,no)=>{resolve=yes;reject=no;}),0);
  const progress=(stale=false)=>{const s=store.get();return setupProgress(s.value,s.error,stale,s.loading,isSetupReminderDismissed);};
  const first=store.refresh();
  assert.deepEqual(progress(),{complete:null,total:0,status:"Checking…"});
  resolve(snapshot);await first;
  const refresh=store.refresh();
  assert.deepEqual(progress(true),{complete:7,total:7,status:""});
  resolve(structuredClone(snapshot));await refresh;
  assert.equal(progress().total,7);
  const failed=store.refresh();reject(new Error("offline"));await failed;
  assert.deepEqual(progress(),{complete:7,total:7,status:""});
  setSetupReminderDismissed(claude,false);
  assert.deepEqual(progress(),{complete:7,total:8,status:""});
  assert.equal(setupMissing(store.get().value!.items),0);
  assert.deepEqual(setupIssues(store.get().value!.items,isSetupReminderDismissed),[claude],"Show reminder restores the guide issue");
  setSetupReminderDismissed(claude,true);
  const recovery=store.refresh();
  resolve({...snapshot,items:snapshot.items.map(i=>i===claude?{...i,state:"ready",evidence:"Verified identity"}:i)});await recovery;
  assert.deepEqual(progress(),{complete:7,total:7,status:""},"dismissed row is never counted as an extra success, even after a real successful probe");
  store.patch(s=>({...s,items:s.items.map((i,n)=>n===0?{...i,id:"rex-link",state:"unknown"}:i)}));
  assert.deepEqual(progress(),{complete:7,total:7,status:""});
  assert.notEqual(setupPresentation(store.get().value!.items[0]!).tone,"success");
  assert.deepEqual(progress(true),{complete:7,total:7,status:""});
  const disconnected=store.refresh();
  resolve({...snapshot,items:snapshot.items.map((i,n)=>n===0?{...i,id:"rex-link",state:"unknown",evidence:undefined}:i)});await disconnected;
  assert.deepEqual(progress(),{complete:6,total:7,status:""});
  assert.equal(setupMissing(store.get().value!.items),1);
});

test("unavailable preference storage is safe and does not hide optional reminders", t=>{
  storage(t);
  Object.defineProperty(globalThis,"localStorage",{configurable:true,get(){throw new Error("blocked");}});
  assert.doesNotThrow(()=>setSetupReminderDismissed(claude,true));
  assert.equal(isSetupReminderDismissed(claude),false);
  assert.doesNotThrow(()=>setSetupReminderDismissed(claude,false));
});

test("dismissed optional alone stops guide warnings while required unknown/failure always warns", t=>{
  storage(t);
  setSetupReminderDismissed(claude,true);
  const raw=structuredClone(claude);
  assert.deepEqual(setupIssues([claude],isSetupReminderDismissed),[]);
  assert.equal(setupGuideNeedsAttention([claude],isSetupReminderDismissed),false);
  assert.equal(setupGuideNeedsAttention([claude]),true,"without the preference this is still an unresolved issue");
  assert.deepEqual(claude,raw);
  assert.equal(claude.state,"unknown","quiet guide does not authenticate Claude");
  for(const state of ["unknown","missing","attention"] as const){
    const required={...rex,state};
    assert.equal(setupGuideNeedsAttention([required,claude],()=>true),true);
    assert.deepEqual(setupIssues([required,claude],()=>true),[required]);
  }
  setSetupReminderDismissed(claude,false);
  assert.equal(setupGuideNeedsAttention([claude],isSetupReminderDismissed),true);
});
