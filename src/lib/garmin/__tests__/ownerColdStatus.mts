// No provider or settlement port. The connected mode reopens both emulator stores.
import { readFileSync } from "node:fs";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { routineStore, type Broker, type Row } from "../routineStore.server";
import { createStatus } from "../routineStatus.server";
import { createRoutineRead } from "../routineRead.server";
import { verifyDeployment, type Keys } from "../routineDeployment.server";
import { digest, requireR1 } from "../routineContracts.server";
import { routineObjects } from "../../../../tools/garmin-private-worker/routineTransport.mts";

const input = JSON.parse(readFileSync(0,"utf8"));
const { policy, now, deployment } = input;
const keys = Object.fromEntries(Object.entries(input.keys).map(([k,pem])=>[k,createPublicKey(String(pem))])) as Keys;
const raw = new Map<string, Row>(input.rows);
const data = new Map<string,{meta:Record<string,string>;bytes:string}>(input.objects);
function denied(): never { throw Error("Read-only"); }
const broker:Broker = {
  database: policy.database,
  async transact(write,run) {
    requireR1(!write);
    return run({get:async paths => new Map(paths.filter(p=>raw.has(p)).map(p=>[p,raw.get(p)!])),commitOnce:denied});
  },
};
const { reader }=routineObjects(policy,async q=>{
  const url=new URL(q.url);
  const row=data.get(decodeURIComponent(url.pathname.split("/").at(-1)!))!;
  requireR1(q.method==="GET" && url.searchParams.get("generation")===row.meta.generation &&
    url.searchParams.get("ifGenerationMatch")===row.meta.generation);
  return url.searchParams.get("alt")==="media" ? Buffer.from(row.bytes,"base64") : Buffer.from(JSON.stringify(row.meta));
},denied);
if (!input.clock) {
  // The independent private-store fixture has no native partition.
  const c={store:routineStore(policy,broker),policy,now:()=>now,enabled:()=>true};
  verifyDeployment(c,deployment,keys,deployment.payload);
  const read=createRoutineRead(c,reader,keys.witness,()=>true);
  const control=createStatus(c,denied,async(id,signal)=>
    (await read(signal,{offset:0,from:0,through:now},id)).rows[0]);
  process.stdout.write(JSON.stringify(await control.status(null,AbortSignal.timeout(5000))));
} else {
  requireR1(!input.rows && (input.pins ? policy.database === "training-garmin-private" && deployment.payload.mode === "production"
    : policy.database === "r1-fixture" && deployment.payload.mode === "fixture"));
  const { ownerEmulator, emulatorPort, sharedDouble } = await import("./ownerEmulator");
  const { routineFirestore } = await import("../../../../tools/garmin-private-worker/routineFirestore.mts");
  const { ownerWorkoutInventory, productionOwnerInventory } = await import("@/services/ownerWorkoutInventory.server");
  const { routineMembership } = await import("../routineMembership.server");
  const { effectiveRunHistory, qualifyRun } = await import("@/utils/effectiveRunHistory");
  const env = await ownerEmulator();
  try {
    const { send, faults } = emulatorPort(env,input.clock,!!input.pins);
    const privateDB = routineFirestore(policy.ownerUid,deployment.payload.project,policy.database,send);
    const store = routineStore(policy,{
      database: privateDB.database,
      transact(write,run) {
        requireR1(!write);
        return privateDB.transact(false,run);
      },
    });
    const authority = input.pins && (await import("../routineOwnerAuthority.server")).verifyOwnerRelease(
      Object.freeze({...input.pins,root:keys.root,writerKey:createPublicKey(input.pins.writerKey)}),
      { policy,keys,deployment,identify:()=>deployment.payload,now:()=>now,current:()=>true,writers:()=>input.writers,firestore:send });
    const c = authority ? { ...authority.context,store } : { store, policy, now: () => now, enabled: () => true };
    verifyDeployment(c,deployment,keys,deployment.payload);
    const inventory = authority ? productionOwnerInventory(sharedDouble(env),authority) : ownerWorkoutInventory(env.db,{
      project: env.project, ownerID: policy.ownerUid, epoch: policy.epoch, policyRevision: 1,
      now: c.now, current: c.enabled, exclusiveThrough: () => policy.endsAt,
    });
    // The constructor verifies the ephemeral fixture issuer. Only a settled
    // read is allowed here. An unfinished promotion must fail the regression.
    const member = routineMembership(c,{...inventory,drain:denied,promote:denied},keys,
      createPrivateKey({key:Buffer.from(input.coverage,"base64"),format:"der",type:"pkcs8"}));
    const read = createRoutineRead(c,reader,keys.witness,denied,member);
    const range = {offset:0,from:0,through:now};
    const control = createStatus(c,denied,async(id,signal)=>(await read(signal,range,id)).rows[0],member);
    const status = await control.status(null,AbortSignal.timeout(5000));
    const page = await read(AbortSignal.timeout(5000),range);
    const runs = effectiveRunHistory([],page.rows.map(qualifyRun),{});
    const miles=runs.reduce((sum,r)=>sum+(r.distanceMiles ?? 0),0);
    if (input.rejection) {
      requireR1(status.state==="rejected" && !page.rows.length && page.next===null && faults.commits===0);
      process.stdout.write(JSON.stringify({status:status.state,miles,commits:faults.commits}));
    } else {
      requireR1(status.state === "completed" && "workoutId" in status && page.next === null && faults.commits === 0);
      process.stdout.write(JSON.stringify({
        status: status.state, latest: digest(status.workoutId), ids: digest(runs.map(r=>r.workoutId)),
        miles, pace: runs.map(r=>r.avgPaceSecPerMile),
        commits: faults.commits,
      }));
    }
  } finally {
    await env.db.terminate();
    await env.rpc.close();
  }
}
