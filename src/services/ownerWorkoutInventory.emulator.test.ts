// @vitest-environment node
import { randomUUID, generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { digest, type Context } from "@/lib/garmin/routineContracts.server";
import { routineMembership } from "@/lib/garmin/routineMembership.server";
import { routineStore } from "@/lib/garmin/routineStore.server";
import { routineFirestore } from "../../tools/garmin-private-worker/routineFirestore.mts";
import { ownerEmulator, ownerOperation, emulatorPort } from "@/lib/garmin/__tests__/ownerEmulator";
import { decodeOwnerSummary } from "./ownerWorkoutParent.server";
import { ownerWorkoutInventory } from "./ownerWorkoutInventory.server";
import { createManualActivityFirestoreRoute } from "@/app/api/manual-activities/guarded/routeComposition";
import { createManualActivityFirestoreReview } from "./manualActivityReview.server";
import { guardedDerivedRoute } from "@/app/api/workouts/derived/routeComposition";
import { workoutWriteBarrier } from "./workoutWriteBarrier.server";
import { derivedStorage } from "./workoutDerivedFirestore.server";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import type { RoutineRegistry } from "@/lib/garmin/routineRuntime.server";
import type { Keys } from "@/lib/garmin/routineDeployment.server";

const start = Date.parse("2026-03-02T16:00:00Z");
const uuid = () => randomUUID().toUpperCase();
const proof = { authorized: () => true, complete:true as const, expectedParents:0 };

describe.skipIf(process.env.D19_EMULATOR !== "isolated")("D19 writer transactions", () => {
  let env: Awaited<ReturnType<typeof ownerEmulator>>;
  beforeAll(async () => { env = await ownerEmulator(); });
  afterAll(async () => { await env?.db.terminate(); await env?.rpc.close(); });

  function writer(ownerID:string) {
    const time = { now:start+3600000, exclusive:true, current:true };
    const now = () => time.now;
    const inventory = ownerWorkoutInventory(env.db,{ ownerID, epoch:"trial",policyRevision:1,project:env.project,now,
      current:()=>time.current,exclusiveThrough:()=>time.exclusive? start+day : 0 });
    const user = env.db.doc("users/"+ownerID);
    const native = inventory.native("owner@example.invalid",async()=>({
      ...inventory.session,emailVerified:true,email:"owner@example.invalid",
    }));
    const slot={key:digest(ownerID),binding:digest([ownerID]),activity:"running",workoutID:randomUUID(),startMs:start,endMs:start+600000};
    const reserve=()=>inventory.reserve(slot,()=>time.current);
    return { inventory,time,user,native,reserve,ownerID,now };
  }
  const day=86400000;

  it("requires an explicit complete inventory and preserves native history, overlaps and children",async()=>{
    const {user,inventory,ownerID}=writer("initial19");
    await expect(inventory.view()).rejects.toThrow();
    const op=ownerOperation(ownerID,uuid(),start);
    const parent=user.collection("healthWorkouts").doc(op.workoutID);
    const row={...decodeOwnerSummary(Buffer.from(op.payload,"base64"),op).parent,syncedAt:new Date(start+day),hasRoute:true};
    await parent.create(row);
    const child=parent.collection("route").doc("000");
    await child.create({index:0});
    const other=user.collection("healthWorkouts").doc(uuid());
    await other.create({...row,workoutId:other.id,distanceMeters:1});
    await expect(inventory.initialize({...proof,expectedParents:2})).rejects.toThrow();
    await other.update({distanceMeters:1609.344});
    await expect(inventory.initialize(proof)).rejects.toThrow();
    expect(await inventory.initialize({...proof,expectedParents:2})).toHaveLength(2);
    expect((await inventory.view()).reviews).toBe(2);
    expect((await parent.get()).get("hasRoute")).toBe(true);
    expect((await child.get()).data()).toEqual({index:0});
    await expect(inventory.initialize({...proof,expectedParents:2})).rejects.toThrow();
    await parent.update({isRunLike:false});
    await expect(inventory.view()).rejects.toThrow();
  });
  it("native first blocks a one millisecond overlap, preserves the real parent and accepts an adjacent run",async()=>{
    const {user,inventory,native,reserve,ownerID}=writer("nativeFirst19");
    await inventory.initialize(proof);
    const op=ownerOperation(ownerID,uuid(),start-599999);
    const accepted=await native.submit(null,op);
    expect(accepted).toMatchObject({receipt:{outcome:{accepted:{generation:2}}}});
    await expect(reserve()).rejects.toThrow();
    expect(await native.lookup(null,op)).toEqual(accepted);
    expect((await user.collection("healthWorkouts").doc(op.workoutID).get()).data()).toMatchObject({
      source:"healthkit",workoutId:op.workoutID,distanceMeters:1609.344,avgPaceSecPerMile:540,
    });
    expect(await native.submit(null,ownerOperation(ownerID,uuid(),start+1))).toMatchObject({receipt:{outcome:{accepted:{}}}});
    expect((await inventory.view()).rows).toHaveLength(2);
  });
  it("reservation first holds the late original once and admits adjacent strength independently",async()=>{
    const {user,inventory,native,reserve,ownerID}=writer("reserved19");
    await inventory.initialize(proof);
    await reserve();
    const op=ownerOperation(ownerID,uuid(),start+599999);
    const held=await native.submit(null,op);
    expect(held).toMatchObject({receipt:{outcome:{heldForReview:{}}}});
    expect(await native.submit(null,op)).toEqual(held);
    expect(await native.submit(null,ownerOperation(ownerID,uuid(),start+600000,true))).toMatchObject({receipt:{outcome:{accepted:{}}}});
    expect((await inventory.view()).reviews).toBe(1);
    expect((await user.collection("healthWorkouts").get()).size).toBe(1);
    expect((await user.collection("ownerWorkoutReceipts").get()).size).toBe(2);
  });
  it("fences mutations after the last scan, refuses unknown writers and safely drains before expiry",async()=>{
    const {inventory,native,ownerID,time}=writer("lease19");
    await inventory.initialize(proof);
    const initial=await inventory.view();
    await inventory.lease(initial.version,time.now+20000,()=>true);
    const second=await inventory.view();
    const op=ownerOperation(ownerID,uuid(),start);
    expect(await native.submit(null,op)).toEqual({kind:"unknown"});
    expect(await inventory.drain()).toBe(false);
    time.now+=19999;
    await expect(inventory.lease(second.version,time.now+1000,()=>true)).rejects.toThrow();
    expect((await inventory.view()).rows).toEqual([]);
    time.now++;
    expect(await native.lookup(null,op)).toEqual({kind:"authoritativelyAbsent"});
    expect(await native.submit(null,op)).toMatchObject({receipt:{outcome:{accepted:{}}}});
    await expect(inventory.lease(initial.version,time.now+1000,()=>true)).rejects.toThrow();
    time.exclusive=false;
    await expect(inventory.view()).rejects.toThrow();
  });

  it("guards manual CRUD, overrides, restoration, deletion, recreation and stale repairs", async()=>{
    const { inventory, user, ownerID,now,time,reserve }=writer("manual19");
    await inventory.initialize(proof);
    await reserve();
    const database="r1-fixture", origin="https://app.invalid";
    const policy={ ownerUid:ownerID,epoch:"trial",database,accountLineage:"account",bindingRevision:"one",
      opensAt:start-1000,endsAt:start+day,grantExpiry:start+day,target:"synthetic",cutoverMs:start,
      prefix:"r1/trial/",bucket:"demo-bucket",deploymentHash:digest("test"),namespace:"trial" };
    const broker=routineFirestore(ownerID,"demo-training",database,emulatorPort(env,{shift:0,rollover:Infinity}).send);
    const context:Context={policy,store:routineStore(policy,broker),now,enabled:()=>time.current};
    const coverage=generateKeyPairSync("ed25519");
    const membership=routineMembership(context,inventory,{coverage:coverage.publicKey} as Keys,coverage.privateKey);
    const verifyOwner=async()=>({ok:true as const,uid:ownerID});
    const config={origin,inventory,context,expectedUid:ownerID,firestore:env.db,timeZone:"America/New_York",verifyOwner,
      enabled:context.enabled,mediate:workoutWriteBarrier(context,inventory)};
    const handler=await createManualActivityFirestoreRoute(config);
    const review=createManualActivityFirestoreReview({...config,authenticate:verifyOwner});
    const registry={context,membership,origin,current:context.enabled,flags:()=>({GARMIN_GUARDED_WORKOUT_WRITES:true}),
      auth:async()=>({verifyIdToken:async()=>({uid:ownerID,email:TRAINING_WEB_OWNER_EMAIL,email_verified:true})})} as RoutineRegistry;
    const derived=await guardedDerivedRoute(registry,env.db);
    const storage=derivedStorage(env.db,context.enabled,registry);
    const id="manual_"+randomUUID(), path=origin+"/api/manual-activities/guarded";
    const input={kind:"outdoor_run",localDate:"2026-03-02",localTime:"10:50",durationSeconds:600,distanceMiles:1,
      avgHeartRate:null,calories:null,title:null,notes:null};
    const headers={origin,authorization:"Bearer synthetic","content-type":"application/json"};
    const request=(url:string,body:object)=>new Request(url,{method:"POST",headers,body:JSON.stringify(body)});
    const post=async(cmd:object)=>(await handler(request(path,{ workoutId:id,...cmd }))).status;
    const stamp=async()=>(await (await review(new Request(path+"?workoutId="+id,{headers}))).json()).review.revision;
    async function override(data:object) {
      const command={workoutId:id,requestId:randomUUID(),action:"override",data};
      const send=(expected:string|null)=>derived(request(origin+"/api/workouts/derived",{...command,expected}));
      const {revision}=await (await send(null)).json();
      expect(revision).toMatch(/^[a-f0-9]{64}$/);
      return send(revision);
    }
    expect(await post({action:"create",input:{...input,localTime:"11:01"}})).toBe(409);
    expect(await post({action:"create",input})).toBe(201);
    const revision=await stamp();
    expect(await post({action:"edit",expectedRevision:revision,input:{...input,localTime:"10:51"}})).toBe(409);
    expect((await override({durationSecondsOverride:601})).status).toBe(409);
    expect((await override({distanceMilesOverride:2})).status).toBe(200);
    expect((await override({isExcluded:true,excludedAt:"now",excludedReason:null})).status).toBe(200);
    expect((await override({isExcluded:false,excludedAt:null,excludedReason:null})).status).toBe(200);
    expect((await user.collection("workoutOverrides").doc(id).get()).get("distanceMilesOverride")).toBe(2);
    expect(await post({action:"edit",expectedRevision:revision,input:{...input,localTime:"10:40"}})).toBe(200);
    const basis=await storage.read(ownerID,id,"weather");
    expect(basis).toBeDefined();
    const repair=()=>storage.updateOnce(ownerID,id,basis!,digest("repair"),digest("hash"),{weather:{}},AbortSignal.timeout(5000));
    expect(await post({action:"delete",expectedRevision:await stamp()})).toBe(200);
    await expect(repair()).rejects.toThrow();
    expect((await user.collection("healthWorkouts").doc(id).get()).exists).toBe(false);
    expect(await post({action:"create",input:{...input,title:"Recreated"}})).toBe(201);
    await expect(repair()).rejects.toThrow();
    expect((await user.collection("healthWorkouts").doc(id).get()).get("weather")).toBeUndefined();
    expect((await inventory.view()).rows).toHaveLength(2);
  },30000);
});
