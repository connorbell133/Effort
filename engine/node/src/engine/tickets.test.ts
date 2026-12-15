import { linearCredential } from "../node/linearCredential.ts";
import { mock as credentialMock } from "node:test";
credentialMock.method(linearCredential, "read", async () => process.env.LINEAR_API_KEY);
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brief, progress } from "./tickets.ts";

test("local ticket briefs take priority and Linear image downloads stay on the uploads origin", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "effort-tickets-")),
    key = process.env.LINEAR_API_KEY;
  process.env.LINEAR_API_KEY = "fixture-token";
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, options: RequestInit) => {
    seen.push(String(input));
    assert.equal((options.headers as Record<string, string>).Authorization, "fixture-token");
    assert.equal(options.redirect, "error");
    if (String(input) === "https://uploads.linear.app/file")
      return new Response("image data", { headers: { "Content-Type": "image/jpeg" } });
    assert.equal(input, "https://api.linear.app/graphql");
    if (JSON.parse(String(options.body)).variables)
      return Response.json({
        data: {
          issue: {
            identifier: "DEV-11",
            title: "A bug",
            url: "https://linear.app/i",
            description: "![screenshot](https://uploads.linear.app/file) ![elsewhere](https://example.org/private)",
          },
        },
      });
    return Response.json({ data: { i1: { identifier: "DEV-2", state: { type: "started", name: "In progress" } } } });
  });
  try {
    writeFileSync(join(root, "child.md"), "# DEV-2 — Local text\nParent: DEV-1\n");
    assert.equal((await brief("DEV-2", root))?.title, "Local text");
    assert.equal(seen.length, 0);
    const remote = await brief("DEV-11", root, root);
    assert.match(remote!.text, /DEV-11-1\.jpg\)/);
    assert.match(remote!.text, /example\.org\/private/);
    assert.equal(readFileSync(join(root, "DEV-11-1.jpg"), "utf8"), "image data");
    assert.deepEqual(seen, ["https://api.linear.app/graphql", "https://uploads.linear.app/file"]);
    const [parent] = await progress(root, []);
    assert.equal(parent.children[0].stage, "doing");
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (key === undefined) delete process.env.LINEAR_API_KEY;
    else process.env.LINEAR_API_KEY = key;
  }
});

test("mapped Linear project IDs drive paginated queries; team prefixes only suggest folders", async (t) => {
  const old = process.env.LINEAR_API_KEY;
  process.env.LINEAR_API_KEY = "fixture-project-query";
  const project = {
    key:'["local","/fixture"]',host:"local",root:"/fixture",name:"Fixture",burst:{},conflicts:[],
    folders:[{path:"/fixture/api",prefixes:["ABC"]},{path:"/fixture/docs",prefixes:["ABC","OTHER-2"]}],
    linear_projects:[{id:"project-uuid",name:"A label, never used as the query ID"}],
  };
  const queries: {id:string;after:string|null}[] = [];
  t.mock.method(globalThis,"fetch",async (_: string | URL, options: RequestInit) => {
    const request = JSON.parse(String(options.body));
    queries.push(request.variables);
    assert.match(request.query,/project\(id:\$id\)/);
    assert.match(request.query,/team\{key\}/);
    const second = request.variables.after === "page-2";
    return Response.json({data:{project:{issues:{nodes:second ? [
      {identifier:"OTHER-2",title:"Another team",team:{key:"OTHER"},state:{name:"Todo"}},
      {identifier:"UNMATCHED-3",title:"Still belongs to project",team:{key:"UNMATCHED"},state:{name:"Todo"}},
    ] : [{identifier:"ABC-1",title:"API",team:{key:"ABC"},state:{name:"Started"}}],pageInfo:{hasNextPage:!second,endCursor:second?null:"page-2"}}}}});
  });
  try {
    const {linearProjectTickets} = await import("./tickets.ts");
    const rows = await linearProjectTickets(project);
    assert.deepEqual(queries,[{id:"project-uuid",after:null},{id:"project-uuid",after:"page-2"}]);
    assert.deepEqual(rows.map(r => [r.id,r.context_folders]),[
      ["ABC-1",["/fixture/api","/fixture/docs"]],["OTHER-2",["/fixture/docs"]],["UNMATCHED-3",[]],
    ]);
    assert.equal(rows[0].project,"project-uuid");
    await linearProjectTickets({...project,key:"another-member",folders:[{path:"/elsewhere",prefixes:["ABC"]}]});
    assert.equal(queries.length,2,"member efforts reuse the API results, but apply their current folder mappings");
  } finally {
    if (old === undefined) delete process.env.LINEAR_API_KEY; else process.env.LINEAR_API_KEY = old;
  }
});

test("Linear rejects GraphQL errors even when HTTP succeeds", async (t) => {
  const old = process.env.LINEAR_API_KEY;
  process.env.LINEAR_API_KEY = "fixture-graphql-error";
  t.mock.method(globalThis,"fetch",async () => Response.json({errors:[{message:"Not authorized"}],data:{issue:{identifier:"ABC-1",title:"Partial data"}}}));
  try { assert.equal(await brief("ABC-1"),null); }
  finally { if (old === undefined) delete process.env.LINEAR_API_KEY; else process.env.LINEAR_API_KEY = old; }
});

test("credential rotation discards cached states and old in-flight results",async(t)=>{
  const {linearStates,clearLinearCaches}=await import("./tickets.ts");
  clearLinearCaches();
  let key="old", finish: ((r:Response)=>void) | undefined;
  t.mock.method(linearCredential,"read",async()=>key);
  t.mock.method(globalThis,"fetch",async (_:unknown,options:RequestInit)=>{
    if ((options.headers as Record<string,string>).Authorization==="old") return new Promise<Response>(r=>{finish=r});
    return Response.json({data:{i0:{identifier:"ROTATE-1",state:{name:"New",type:"started"}}}});
  });
  const old=linearStates(["ROTATE-1"]);
  while(!finish) await new Promise(r=>setImmediate(r));
  key="new";
  assert.equal((await linearStates(["ROTATE-1"]))["ROTATE-1"].name,"New");
  finish(Response.json({data:{i0:{identifier:"ROTATE-1",state:{name:"Old",type:"completed"}}}}));
  assert.deepEqual(await old,{});
  assert.equal((await linearStates(["ROTATE-1"]))["ROTATE-1"].name,"New");
});
test("unavailable optional Linear does not break local boards",async(t)=>{
  const {linearStates,linearProjectTickets}=await import("./tickets.ts");
  t.mock.method(linearCredential,"read",async()=>{throw Error("locked")});
  assert.deepEqual(await linearStates(["LOCAL-1"]),{});
  assert.deepEqual(await linearProjectTickets({linear_projects:[{id:"id"}]} as any),[]);
});
test("project queries discard old in-flight results after credential rotation",async(t)=>{
  const {linearProjectTickets,clearLinearCaches}=await import("./tickets.ts");clearLinearCaches();
  let key="project-old", finish:((r:Response)=>void)|undefined;
  const project={linear_projects:[{id:"p"}],folders:[]} as any;
  const result=(title:string)=>Response.json({data:{project:{issues:{nodes:[{identifier:"ROTATE-2",title}],pageInfo:{hasNextPage:false}}}}});
  t.mock.method(linearCredential,"read",async()=>key);
  t.mock.method(globalThis,"fetch",async(_:unknown,o:RequestInit)=>{
    if((o.headers as Record<string,string>).Authorization==="project-old")return new Promise<Response>(r=>{finish=r});
    return result("New");
  });
  const old=linearProjectTickets(project);
  while(!finish)await new Promise(r=>setImmediate(r));
  key="project-new";assert.equal((await linearProjectTickets(project))[0].title,"New");
  finish(result("Old"));assert.deepEqual(await old,[]);
});

test("Work distinguishes an empty Linear response from an unavailable mapping and retries the failed project", async t => {
  const { linearProjectWork, clearLinearCaches } = await import("./tickets.ts");
  clearLinearCaches();
  t.mock.method(linearCredential, "read", async () => "test-key");
  let available = false;
  t.mock.method(globalThis, "fetch", async () => available
    ? Response.json({ data: { project: { issues: { nodes: [], pageInfo: {hasNextPage:false} } } } })
    : Promise.reject(Error("offline")));
  const project = { linear_projects: [{ id: "mapped" }], folders: [] } as any;
  assert.deepEqual(await linearProjectWork(null), { status: "unconfigured", tickets: [] });
  assert.deepEqual(await linearProjectWork(project), { status: "unavailable", tickets: [] });
  available = true;
  assert.deepEqual(await linearProjectWork(project, true), { status: "ready", tickets: [] });
});
