// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { syntheticRelease } from "./ownerRelease";
import { verifyOwnerRelease } from "../routineOwnerAuthority.server";
import { productionOwnerInventory, ownerWorkoutInventory } from "@/services/ownerWorkoutInventory.server";
import { ownerRegistration, withProductionOwner, withOwnerSync } from "../routineOwnerRegistration.server";
import { discoveryPort, importPort } from "../routineProvider.server";
import { POST } from "@/app/api/workouts/native/route";

import { ownerOperation } from "./ownerEmulator";
import { decodeOwnerSummary, historicalRow, parentFacts } from "@/services/ownerWorkoutParent.server";
import { nextRoutineCharges, firstRoutineManualLimits } from "../routineManualAdmission.server";

const create = () => syntheticRelease("owner",()=>1800000000000,vi.fn());
it.each(["root","owner","generation","web","release","project","database","deployment","revoked","expired",
  "writers","stale","fixture","legacy","missing"] as const)("denies %s evidence before storage",fault=>{
  const { pins,ports,state,release } = create();
  const copy = {...pins};
  switch (fault) {
    case "root": copy.root=generateKeyPairSync("ed25519").publicKey; break;
    case "owner": copy.ownerUid="different"; break;
    case "generation": copy.generation++; break;
    case "web": copy.webSha="c".repeat(40); break;
    case "release": copy.releaseHash="f".repeat(64); break;
    case "project": ports.identify=()=>({...release,project:"demo-training"}); break;
    case "database": ports.policy.database="(default)"; break;
    case "deployment": ports.identify=()=>({...release,revision:"other"}); break;
    case "revoked": state.active=false; break;
    case "expired": ports.now=()=>release.expiresMs; break;
    case "writers": state.guarded=false; break;
    case "stale": state.lag=30000; break;
    case "fixture": release.mode="fixture"; break;
    case "legacy": ports.policy.database="training-garmin-r1-supervised-b"; break;
    case "missing": ports.writers=undefined!; break;
  }
  expect(()=>verifyOwnerRelease(Object.freeze(copy),ports)).toThrow();
  expect(ports.firestore).not.toHaveBeenCalled();
});

it("keeps inventory constructors separate and checks the writer until the last millisecond",()=>{
  const { pins,ports,state }=create();
  const release=verifyOwnerRelease(pins,ports);
  const db={databaseId:"(default)",projectId:"demo-training"} as never;
  expect(()=>productionOwnerInventory(db,release)).toThrow();
  expect(()=>productionOwnerInventory(db,{...release})).toThrow();
  expect(()=>ownerWorkoutInventory(db,{project:"malignant-metro"} as never)).toThrow();
  state.lag=29999;
  expect(release.context.enabled()).toBe(true);
  state.lag++;
  expect(release.context.enabled()).toBe(false);
});
it("never resolves an uninstalled, failed or nested registration",async()=>{
  const {pins}=create();
  const load=vi.fn(async()=>{ throw Error("Absent"); });
  const resolve=()=>ownerRegistration()!(AbortSignal.timeout(5000));
  expect((await POST(new Request("https://app.invalid"))).status).toBe(404);
  expect(await withProductionOwner(pins,load,()=>withOwnerSync(undefined!,resolve))).toBeUndefined();
  expect(await withProductionOwner(pins,load,()=>withProductionOwner(pins,load,resolve))).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
  expect(await withProductionOwner(pins,load,resolve)).toBeUndefined();
  expect(load).toHaveBeenCalledOnce();
  expect(ownerRegistration()).toBeUndefined();
});

it.each([[401,"unauthorized"],[403,"forbidden"],[429,"deferred"],[404,"incomplete"],[503,"unavailable"]])(
  "meters provider %i before refusing without a resend",async(status,code)=>{
    const {pins,ports}=create();
    const { context }=verifyOwnerRelease(pins,ports);
    const close=vi.fn();
    const sendOnce=vi.fn(async()=>({ status:Number(status),headers:new Headers(),
      body:(async function*(){yield Buffer.from("body");})(),close }));
    const credential=()=>({role:"discovery" as const,accountLineage:"account",version:"1",
      apiKey:"synthetic",continuityKey:Buffer.alloc(32)});
    const port=discoveryPort(context,{credential,sendOnce});
    const reply=await port.send({step:"token"},AbortSignal.timeout(1000));
    const stream=reply.chunks[Symbol.asyncIterator]();
    expect((await stream.next()).value.length).toBe(4);
    await expect(stream.next()).rejects.toMatchObject({code});
    expect(close).toHaveBeenCalledOnce();
    await expect(importPort(context,{credential,sendOnce}).send("token","123",AbortSignal.timeout(1000))).rejects.toThrow();
    expect(sendOnce).toHaveBeenCalledOnce();
  });

it.each(["traditional_strength_training","rowing","yoga"])("accepts MEA's actual %s display and Swift escaping",activityType=>{
  const op=ownerOperation("owner","00000000-0000-4000-8000-000000000001",1700000000000,true);
  const raw=JSON.parse(Buffer.from(op.payload,"base64").toString());
  const bytes=Buffer.from(JSON.stringify({...raw,activityType,displayType:"Workout"}).replace("/","\\/"));
  const {parent,facts}=decodeOwnerSummary(bytes,op);
  expect(facts.activity).toBe(activityType);
  expect(parentFacts(op.workoutID,{...parent,syncedAt:{toMillis:()=>1700000000000.123},
    startDate:{toMillis:()=>facts.startMs+0.123},endDate:{toMillis:()=>facts.endMs+0.123}}))
    .toEqual({...facts,endMs:facts.endMs+1});
  expect(()=>decodeOwnerSummary(Buffer.from('{"schema":"other",'+bytes.toString().slice(1)),op)).toThrow();
});
it("conservatively projects a stored native run with rounded duration and unknown distance",()=>{
  const start=1700000000000, id="00000000-0000-4000-8000-000000000001";
  const op=ownerOperation("owner",id,start);
  const { parent }=decodeOwnerSummary(Buffer.from(op.payload,"base64"),op);
  const { distanceMiles, distanceMeters, ...stored }=parent;
  const legacy={...stored,syncedAt:new Date(start+700000),endDate:new Date(start+599500),durationSeconds:600};
  expect(historicalRow("owner",id,legacy,1)).toMatchObject({startMs:start,endMs:start+600000});
  expect(()=>parentFacts(id,legacy)).toThrow();
  expect(()=>historicalRow("owner",id,{...legacy,durationSeconds:601},1)).toThrow();
  expect(()=>historicalRow("owner",id,{...legacy,distanceMiles},1)).toThrow();
  expect(()=>historicalRow("owner",id,{...legacy,distanceMiles,distanceMeters,source:"other"},1)).toThrow();
});
it("rejects daily and epoch import exhaustion at the exact charge ceilings",()=>{
  const max=firstRoutineManualLimits;
  expect(nextRoutineCharges({imports:1,requests:4,bytes:8388608},1,max)).toBeUndefined();
  const last=nextRoutineCharges({imports:6,requests:24,bytes:6*8388608},0,max)!;
  expect(last).toEqual({daily:1,counters:{imports:7,requests:28,bytes:7*8388608}});
  expect(nextRoutineCharges(last.counters,0,max)).toBeUndefined();
});
