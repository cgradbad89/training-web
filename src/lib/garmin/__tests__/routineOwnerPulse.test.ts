// @vitest-environment node
import { expect, it, vi } from "vitest";
import { freshness } from "../routineFreshness.server";
import { emptyLedger } from "../routineStore.server";
import { type Context, type Policy } from "../routineContracts.server";
import { inventoryConflicts } from "@/services/ownerWorkoutInventory.server";
import { decodeOwnerSummary } from "@/services/ownerWorkoutParent.server";
import { ownerOperation } from "./ownerEmulator";

function session() {
  const now = Date.parse("2026-01-01T12:00:00Z");
  const p = { database:"r1-fixture",opensAt:now-1000,endsAt:now+86400000,grantExpiry:now+86400000 } as Policy;
  const time = { at:now, allowed:true };
  const ledger = emptyLedger(p);
  const read = vi.fn(async()=>ledger);
  const context:Context = { policy:p,store:{database:p.database,read,once:async()=>{throw Error("unexpected write");}},
    enabled:()=>time.allowed,now:()=>time.at };
  let change!:()=>void;
  const detach = vi.fn();
  const watch = (qualify: NonNullable<Parameters<typeof freshness>[5]>) => {
    const legacy=vi.fn(async()=>true);
    const reader=freshness(context,notify=>{change=notify;notify();return detach;},async()=>time.allowed,
      new AbortController().signal,legacy,qualify).body!.getReader();
    return { reader, legacy, notify:()=>change(), async frame(){
      const row=await reader.read();
      return row.done ? null : JSON.parse(new TextDecoder().decode(row.value));
    }};
  };
  return { time,watch,now,detach };
}

it.each([4999,5000])("enforces the strict shared %i ms deadline after qualification",async ms=>{
  const {watch,time,now}=session();
  const stream=watch(async()=>{time.at+=ms;return 1;});
  expect(await stream.frame()).toEqual(ms===4999?{version:0,shared:1,until:now+20000}:null);
  expect(stream.legacy).not.toHaveBeenCalled();
  await stream.reader.cancel();
});

it.each([1,2])("supersedes a stale pulse during scan %i without a withdrawal or targeted lookup",async position=>{
  const {watch,detach}=session();
  const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
  let count=0;
  const stream=watch(async(_v,_until,_signal,current)=>{
    const mine=++count;
    for (let scan=1;scan<=2;scan++) {
      if (mine===1 && scan===position) { entered.resolve(); await release.promise; }
      if (!current()) throw Error("Stale scan");
    }
    return mine;
  });
  await entered.promise;
  stream.notify();
  expect(await stream.frame()).toEqual({version:-1,until:0});
  expect(await stream.frame()).toMatchObject({version:0,shared:2});
  release.resolve();
  await Promise.resolve();
  stream.notify();
  expect(await stream.frame()).toEqual({version:-1,until:0});
  expect(await stream.frame()).toMatchObject({version:0,shared:3});
  expect(stream.legacy).not.toHaveBeenCalled();
  await stream.reader.cancel();
  expect(detach).toHaveBeenCalledOnce();
});

it("rejects authority loss between scans without issuing a frame",async()=>{
  const {watch,time}=session();
  expect(await watch(async()=>{time.allowed=false;return 1;}).frame()).toBeNull();
});

it("rejects over-capacity history instead of truncating",()=>{
  expect(()=>inventoryConflicts(Array(3201).fill(null))).toThrow();
});
it.each([{source:"manual"},{distanceMeters:1},{schema:"mea-workout/v2"},{durationSeconds:601},
  {isRunLike:false},{startMs:0},{generation:8},{workoutId:"not-a-uuid"}])("refuses malformed MEA field %j",patch=>{
  const op=ownerOperation("demo","00000000-0000-4000-8000-000000000001",1700000000000);
  const data=JSON.parse(Buffer.from(op.payload,"base64").toString());
  expect(()=>decodeOwnerSummary(Buffer.from(JSON.stringify({...data,...patch})),op)).toThrow();
});
