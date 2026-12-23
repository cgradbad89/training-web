import {workoutTarget} from "@/services/workoutTarget.server";
import { whileGuardedClientOpen } from "@/services/guardedClientDeadline";
import type { createManualStandaloneCreate } from "@/services/manualStandaloneCreate.server";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import type { createManualActivityMediation, ManualMediationCommand } from "@/services/manualActivityMediation.server";

const path = "/api/manual-activities/guarded";
const fields = "avgHeartRate,calories,distanceMiles,durationSeconds,kind,localDate,localTime,notes,title";
const text = (x: unknown) => typeof x === "string";
const number = (x: unknown) => typeof x === "number" && Number.isFinite(x);
const reply = (status: number, result: string) => Response.json({ status: result }, {
  status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
});

export function createManualActivityRoute(config?: {
  origin: string;
  expectedUid: string;
  execute: ReturnType<typeof createManualActivityMediation>;
  create?: ReturnType<typeof createManualStandaloneCreate>;
  verifyOwner?: typeof verifyHubOwner;
}) {
  if (!config) return async () => reply(404, "disabled");
  const { origin, expectedUid, execute, verifyOwner = verifyHubOwner } = config;
  if (new URL(origin).origin !== origin || !origin.startsWith("https://") || !/^[A-Za-z0-9_-]{1,128}$/.test(expectedUid)) {
    throw Error("Manual activity route unavailable");
  }
  return async (request: Request) => {
    try {
      const url = new URL(request.url);
      if (request.method !== "POST" || url.href !== origin + path || request.headers.get("origin") !== origin ||
          (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin") ||
          request.headers.get("content-type") !== "application/json" || request.headers.has("content-encoding")) return reply(403, "blocked");
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
      signal.throwIfAborted();
      const owner = await whileGuardedClientOpen(signal, () => verifyOwner(request));
      if (!owner.ok) return reply(owner.status, "blocked");
      if (owner.uid !== expectedUid || signal.aborted) return reply(403, "blocked");
      const reader = request.body?.getReader();
      if (!reader) return reply(400, "blocked");
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      let raw = "", size = 0;
      const cancel = () => { void reader.cancel().catch(() => undefined); };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        while (!signal.aborted) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > 4096) return reply(413, "blocked");
          raw += decoder.decode(chunk.value, { stream: true });
        }
        raw += decoder.decode();
      } finally {
        signal.removeEventListener("abort", cancel);
        cancel();
        reader.releaseLock();
      }
      signal.throwIfAborted();
      const input = JSON.parse(raw);
      if (!input || Object.getPrototypeOf(input) !== Object.prototype || JSON.stringify(input) !== raw ||
          !text(input.workoutId) || (input.action !== "create" && !text(input.expectedRevision))) return reply(400, "blocked");
      const keys = Object.keys(input).sort().join(",");
      if (input.action === "delete") {
        if (keys !== "action,expectedRevision,workoutId") return reply(400, "blocked");
      } else if (input.action === "edit" || input.action === "create") {
        const data = input.input;
        if (keys !== (input.action === "create" ? "action,input,workoutId" : "action,expectedRevision,input,workoutId") || !data ||
            Object.getPrototypeOf(data) !== Object.prototype || Object.keys(data).sort().join(",") !== fields ||
            ![data.kind, data.localDate, data.localTime].every(text) || !number(data.durationSeconds) ||
            ![data.avgHeartRate, data.calories, data.distanceMiles].every(v => v === null || number(v)) ||
            ![data.notes, data.title].every(v => v === null || text(v))) return reply(400, "blocked");
      } else return reply(400, "blocked");
      // First body was consumed but auth request must retain the original bearer.
      const proof = new Request(request.url, { headers: request.headers, signal });
      if (input.action === "create") {
        const create = config.create;
        if (!create) return reply(404, "disabled");
        if (!/^manual_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.workoutId)) return reply(400, "blocked");
        const result = await whileGuardedClientOpen(signal, () => create(proof, { workoutId: input.workoutId, input: input.input }));
        return reply(result === "created" ? 201 : result === "held" ? 409 : 503, result);
      }
      const result = await whileGuardedClientOpen(signal, () => execute(proof, input as ManualMediationCommand));
      if (signal.aborted) return reply(503, "unavailable");
      return reply(result === "updated" || result === "deleted" ? 200 : result === "blocked" ? 409 : 503, result);
    } catch { return reply(503, "unavailable"); }
  };
}

/** Exact optional server composition. The actual route intentionally does not
 * call this factory until the activation/runtime and revision feed are approved. */
export async function createManualActivityFirestoreRoute(config: {
  origin: string;
  expectedUid: string;
  timeZone: string;
  inventory?: import("@/services/ownerWorkoutInventory.server").OwnerInventory;
  enabled:()=>boolean;context?:import("@/lib/garmin/routineContracts.server").Context;
  verifyOwner:typeof verifyHubOwner;
  mediate:ReturnType<typeof import("@/services/workoutWriteBarrier.server").workoutWriteBarrier>;
  firestore: import("firebase-admin/firestore").Firestore;
}) {
  if(!config.enabled() || !workoutTarget(config.firestore,config.context,config.origin,config.inventory) ||
    (config.context && config.context.policy.ownerUid!==config.expectedUid))return createManualActivityRoute();
  const {validateManualActivityInput,MANUAL_ACTIVITY_KINDS}=await import("@/utils/manualActivity");
  const {localStart,exactRevision,workoutIdPattern}=await import("@/services/manualActivityMediation.server");
  function valid(input:import("@/utils/manualActivity").ManualActivityInput){
    try{return Object.hasOwn(MANUAL_ACTIVITY_KINDS,input.kind)&&!Object.keys(validateManualActivityInput(input,new Date(config.inventory && config.context ? config.context.now() : Date.now()))).length&&!!localStart(input,config.timeZone);}
    catch{return false;}
  }
  const { createManualActivityFirestoreMediation } = await import("@/services/manualActivityMediation.server");
  const {composeManualStandaloneFirestoreCreate}=await import("@/services/manualStandaloneCreate.server");
  const {origin,expectedUid,firestore:db,timeZone,verifyOwner,mediate}=config;
  const read=async(key:string)=>{
    const snapshot=await db.doc("users/"+expectedUid+"/workoutWriteReceipts/"+key).get();
    return snapshot.exists?{key:snapshot.get("key"),result:snapshot.get("result")}:undefined;
  };
  const verify:typeof verifyHubOwner=async request=>{
    const owner=await verifyOwner(request);
    return config.enabled() && owner.ok && owner.uid===expectedUid?owner:{ok:false,status:403,error:"Unavailable"};
  };
  return createManualActivityRoute({origin,expectedUid,verifyOwner:verify,
    execute:async(request,cmd)=>!workoutIdPattern.test(cmd.workoutId)||!exactRevision.test(cmd.expectedRevision)||cmd.action==="edit"&&!valid(cmd.input)?"blocked":mediate(expectedUid,cmd,request.signal,read,async key=>{
      const execute=await createManualActivityFirestoreMediation(db,timeZone,key,verify,config.context,config.inventory);
      await execute(request,cmd);
    }),
    create:async(request,cmd)=>!valid(cmd.input)?"held":mediate(expectedUid,{action:"create",...cmd},request.signal,read,async key=>{
      await composeManualStandaloneFirestoreCreate(db,timeZone,key,verify,config.context,config.inventory)(request,cmd);
    }),
  });
}
