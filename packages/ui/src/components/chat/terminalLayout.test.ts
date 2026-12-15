import assert from "node:assert/strict";
import { test } from "node:test";
import { terminalLayout, observeTerminalLayout } from "./terminalLayout.ts";
import type { GespenstTerminal } from "@gespenst/core";

test("fit uses complete font cells and keeps all four edges of the acknowledged grid visible", () => {
  const grid = { columns: 173, rows: 61 };
  for (const [width,height,cellWidth,cellHeight] of [[655.25,782,7.5,16.5],[1330,750.5,8,16],[311,441,8,17]]) {
    const fit = terminalLayout(width,height,cellWidth,cellHeight,grid)!;
    assert.equal(fit.columns, Math.floor(width / cellWidth));
    assert.equal(fit.rows, Math.floor(height / cellHeight));
    assert(fit.width * fit.scale <= width + 1e-9);
    assert(fit.height * fit.scale <= height + 1e-9);
    const x = (grid.columns - 0.5) * cellWidth * fit.scale;
    const y = (grid.rows - 0.5) * cellHeight * fit.scale;
    assert.equal(Math.floor(x / fit.scale / cellWidth), grid.columns - 1);
    assert.equal(Math.floor(y / fit.scale / cellHeight), grid.rows - 1);
  }
  assert.equal(terminalLayout(0, 400, 8, 16, grid), null);
});

test("a small Rex grid fills the Session-panel viewport on its limiting axis", () => {
  const fit = terminalLayout(1220, 960, 8, 16, { columns: 80, rows: 24 })!;
  assert.equal(fit.width * fit.scale, 1220);
  assert(fit.height * fit.scale <= 960);
});

test("passive, owned and hidden layouts stay local; pending resize follows only the latest visible size", async t => {
  const win = Object.assign(new EventTarget(), {devicePixelRatio: 2, matchMedia: () => new EventTarget()});
  const input = {};
  const inner = Object.assign(new EventTarget(), {activeElement:input});
  const frame = {contentDocument:inner, style:{}};
  const doc = Object.assign(new EventTarget(), {activeElement:null as unknown, hasFocus:()=>true, hidden:false});
  let width = 600;
  const viewport = {getBoundingClientRect:()=>({width,height:502}), dataset:{} as Record<string,string>};
  const grid = {columns:120,rows:50};
  const term = {geometry:{cellWidthPx:15,cellHeightPx:32}, element:{contains:(el:unknown)=>el===input},resize(){}};
  const requests: number[][] = [];
  let current!: () => boolean;
  let finish!: (ack:{columns:number;rows:number;owned:boolean})=>void;
  let observe!:()=>void, tick:(()=>void)|undefined;
  for (const [name, value] of Object.entries({window:win, document:doc,
    ResizeObserver:class {constructor(cb:()=>void){observe=cb} observe(){} disconnect(){}},
    requestAnimationFrame:(cb:()=>void)=>{tick=cb;return 1},cancelAnimationFrame:()=>{tick=undefined}})) {
    const original=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>original?Object.defineProperty(globalThis,name,original):Reflect.deleteProperty(globalThis,name));
  }
  const settle = async () => { tick?.(); tick=undefined; await new Promise(r=>setImmediate(r)); };
  const displayable: boolean[] = [];
  const layout=observeTerminalLayout(viewport as unknown as HTMLElement,frame as unknown as HTMLIFrameElement,
    term as unknown as GespenstTerminal,grid,(c,r,stillCurrent)=>{current=stillCurrent; requests.push([c,r]);return new Promise(res=>{finish=res})}, error => assert.fail(String(error)), visible => displayable.push(visible));
  assert(!displayable.includes(true), "snapshot and first nonzero viewport are insufficient");
  layout.confirm({ columns: 120, rows: 50, owned: false, revision: 0, through: 2 });
  assert.equal(displayable.at(-1), false, "queued VT must be rendered before reveal");
  layout.redrawn();
  assert.equal(displayable.at(-1), true);
  assert.deepEqual(requests,[]);
  layout.grid(120,50,true);
  doc.activeElement=frame; inner.dispatchEvent(new Event("focusin")); await settle();
  assert.deepEqual(requests,[]);
  layout.grid(120,50,false);
  assert.deepEqual(requests,[[80,31]]);
  width=640; observe(); width=730; observe(); await settle();
  finish({columns:79,rows:30,owned:false}); await settle();
  assert.deepEqual(requests,[[80,31],[97,31]]);
  assert.equal(viewport.dataset.grid,"120x50"); // Signed frames determine VT order.
  layout.grid(79,30,true);
  finish({columns:97,rows:31,owned:false}); await settle(); // Older ack cannot clear the new owner.
  assert.equal(viewport.dataset.grid,"79x30");
  // A BEL (or other ordinary output) cannot certify the new grid. Its fresh snapshot can.
  layout.redrawn();
  assert.equal(displayable.at(-1), false);
  layout.snapshot(79,30);
  layout.confirm({columns:79,rows:30,owned:true,revision:4,through:1});
  assert.equal(displayable.at(-1), true);
  width=505; observe(); await settle();
  assert.equal(requests.length,2);
  width=0; layout.grid(79,30,false); await settle(); assert.equal(requests.length,2);
  width=505; observe(); await settle(); assert.deepEqual(requests.at(-1),[67,31]);
  // A zoom/monitor change remeasures the font and viewport; while hidden it sends no request.
  doc.hidden=true; win.devicePixelRatio=1;
  term.geometry.cellWidthPx=8; term.geometry.cellHeightPx=16;
  win.dispatchEvent(new Event("resize")); await settle();
  finish({columns:67,rows:31,owned:false}); await settle();
  assert.equal(requests.length,3);
  doc.hidden=false; doc.dispatchEvent(new Event("visibilitychange")); await settle();
  assert.deepEqual(requests.at(-1),[63,31]);
  // An ack and its matching stream event suppress duplicates, but a later independent resize refits.
  finish({columns:62,rows:31,owned:false}); await settle();
  layout.grid(62,31,false); await settle();
  layout.snapshot(62,31);
  layout.confirm({columns:62,rows:31,owned:false,revision:Number(viewport.dataset.gridCount)+1,through:1});
  await settle();
  assert.equal(requests.length,4);
  layout.grid(120,50,false); await settle();
  assert.deepEqual(requests.at(-1),[63,31]); assert.equal(requests.length,5);
  // The asynchronous size lookup must check this predicate immediately before its resize write.
  assert.equal(current(),true);
  doc.activeElement=null;
  assert.equal(current(),false);
  const before={...viewport.dataset};
  layout.close(); finish({columns:67,rows:31,owned:false}); await settle();
  assert.deepEqual(viewport.dataset,before);
});
