import {createHash,verify,type KeyObject} from "node:crypto";
import type {RoutineRouteCommand,RoutineRouteResult} from "@/app/api/garmin/workouts/manual/routeComposition";

type Receipt=Readonly<{ command:RoutineRouteCommand; cutover:number; end:number; partition:string; snapshot:string;
  retirementDigest:string; committedThrough:number; reconciledThrough:number;
  scannedPages:number; exhausted:boolean; matches:number; complete:boolean; issuedAt:number; expiresAt:number }>;
type Policy=Readonly<{ownerUid:string;accountLineage:string;epoch:string;executionTarget:string;cutover:number; partition:string; snapshot:string; retirementDigest:string}>;
const hex=/^[a-f0-9]{64}$/;
const maxPages=32;
function waitDispatch<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{
  return new Promise((resolve,reject)=>{
    const stop=()=>reject(Error("Direct observation expired"));
    if(signal.aborted)stop();else signal.addEventListener("abort",stop,{once:true});
    promise.then(resolve,reject).finally(()=>signal.removeEventListener("abort",stop));
  });
}
export function directIntervalsIntersect(start:number,end:number,oldStart:number,oldEnd:number) {
  if (![start,end,oldStart,oldEnd].every(valid) || end<=start || oldEnd<=oldStart) throw Error("Invalid workout interval");
  return oldStart<end && oldEnd>start;
}
const valid=(n:number)=>Number.isSafeInteger(n)&&n>0;
export function directCutoverEvidenceBytes(p:Receipt) {
  const c=p.command;
  return Buffer.from(JSON.stringify(["training-web/direct-cutover/no-overlap-v1",c.ownerUid,c.accountLineage,c.epoch,
    c.executionTarget,c.activityId,c.workoutStartMs,c.requestId,c.dispatchId,c.deadline,p.cutover,p.end,p.partition,p.snapshot,p.retirementDigest,
    p.committedThrough,p.reconciledThrough,p.scannedPages,p.exhausted,p.matches,p.complete,p.issuedAt,p.expiresAt]));
}

export type DirectExecutionPin=Readonly<{command:RoutineRouteCommand; start:number; end:number; deadline:number;
  partition:string; snapshot:string; retirementDigest:string; committedThrough:number; reconciledThrough:number;
  evidenceDigest:string}>;
type Acquired=Readonly<{activityId:string;start:number;end:number; evidenceDigest:string; artifact:unknown}>;
export type DirectExecutor=Readonly<{
  // An implementation must durably reserve once and acquire privately. No
  // accepted projection or visible/analytics write may happen in this phase.
  // Durable identity remains held if no matching publication follows; never reissue or release here.

  acquireOnce:(pin:DirectExecutionPin,signal:AbortSignal)=>Promise<Acquired|undefined>;
  // The writer must independently enforce the same expiry/digest and exact
  // durable identity. A provider may still settle an already-issued write.
  publishOnce:(pin:DirectExecutionPin,artifact:Acquired,signal:AbortSignal)=>Promise<RoutineRouteResult>;
}>;

/** Admission-only guard; no linking, display, network, or production runtime.
 * The independent authority must prove actual coverage and writer drain, not
 * just an empty query. Its sealed snapshot query must exhaust old.start<end
 * without a lower bound, testing old.end>start; incomplete capped scans stay held. Existing durable admission still owns once-only identity. */
export function createDirectCutoverGuard(config?: Readonly<{
  policy:Policy; anchor:KeyObject; now?:()=>number;
  evidence:(c:RoutineRouteCommand,s:AbortSignal)=>Promise<{receipt:Receipt; signature:Uint8Array}|undefined>;
  executor?:DirectExecutor;
}>) {
  return async (c:RoutineRouteCommand,caller:AbortSignal):Promise<RoutineRouteResult>=>{
    let invoked=false;
    try {
      if(!config?.executor || caller.aborted)return {status:"review"};
      const {policy,anchor,now=Date.now}=config;
      const at=now();
      if(anchor.type!=="public" || anchor.asymmetricKeyType!=="ed25519" || !valid(at) || !valid(policy.cutover) ||
          c.ownerUid!==policy.ownerUid || c.accountLineage!==policy.accountLineage || c.epoch!==policy.epoch ||
          c.executionTarget!==policy.executionTarget || !valid(c.workoutStartMs) || !valid(c.deadline) ||
          c.workoutStartMs<policy.cutover || c.workoutStartMs>=at || c.deadline<=at || c.deadline-at>30_000) return {status:"review"};
      const signal=AbortSignal.any([caller,AbortSignal.timeout(c.deadline-at)]);
      const expected=Object.freeze({...c});
      const found=await waitDispatch(config.evidence(expected,signal),signal);
      if(!found || signal.aborted)return {status:"review"};
      const p=Object.freeze({...found.receipt,command:Object.freeze({...found.receipt.command})});
      const t=now(),expiry=Math.min(p.expiresAt,c.deadline);
      if(!valid(t)||t<at||!valid(expiry)||t>=expiry||p.cutover!==policy.cutover||
          !valid(p.end)||p.end<=c.workoutStartMs||p.end>p.issuedAt||
          typeof p.partition!=="string"||!p.partition||p.partition!==policy.partition||
          !hex.test(p.snapshot)||p.snapshot!==policy.snapshot||
          !hex.test(p.retirementDigest)||p.retirementDigest!==policy.retirementDigest||
          !valid(p.committedThrough)||!valid(p.reconciledThrough)||p.reconciledThrough<p.end||
          p.committedThrough<p.reconciledThrough||p.committedThrough>p.issuedAt||
          !valid(p.scannedPages)||p.scannedPages>maxPages||p.exhausted!==true||
          p.matches!==0||p.complete!==true||!valid(p.issuedAt)||p.issuedAt>t||
          !valid(p.expiresAt)||p.expiresAt-p.issuedAt>30_000||p.expiresAt>c.deadline||
          !(found.signature instanceof Uint8Array)||found.signature.byteLength!==64||
          !directCutoverEvidenceBytes({...p,command:expected}).equals(directCutoverEvidenceBytes(p))||
          !verify(null,directCutoverEvidenceBytes(p),anchor,found.signature))return {status:"review"};
      const bounded=AbortSignal.any([signal,AbortSignal.timeout(expiry-t)]);
      const before=now();
      if(bounded.aborted||!valid(before)||before<t||before>=expiry)return {status:"review"};
      const pin=Object.freeze({command:Object.freeze({...expected,deadline:expiry}),start:expected.workoutStartMs,
        end:p.end,deadline:expiry,partition:p.partition,snapshot:p.snapshot,retirementDigest:p.retirementDigest,
        committedThrough:p.committedThrough,reconciledThrough:p.reconciledThrough,
        evidenceDigest:createHash("sha256").update(directCutoverEvidenceBytes(p)).update(found.signature).digest("hex")});
      invoked=true;
      const acquired=await waitDispatch(config.executor.acquireOnce(pin,bounded),bounded);
      const after=now();
      if(bounded.aborted||!valid(after)||after<before||after>=expiry)return {status:"pending"};
      if(!acquired||acquired.activityId!==expected.activityId||acquired.start!==pin.start||
          acquired.end!==pin.end||acquired.evidenceDigest!==pin.evidenceDigest)return {status:"review"};
      const artifact=Object.freeze({...acquired});
      const beforePublish=now();
      if(bounded.aborted||!valid(beforePublish)||beforePublish<after||beforePublish>=expiry)return {status:"pending"};
      const result=await waitDispatch(config.executor.publishOnce(pin,artifact,bounded),bounded);
      const settled=now();
      return bounded.aborted||!valid(settled)||settled<beforePublish||settled>=expiry?{status:"pending"}:result;
    }catch{return {status:invoked?"pending":"review"};}
  };
}

type ScanRow=Readonly<{id:string;start:number;end:number}>;
/** Exact read-only snapshot adapter for the future independent evidence issuer.
 * A page provider must implement this upper-bound-only query and issue stable
 * cursors; it is not available in deployed runtime. Incomplete scans throw. */
export async function scanDirectLegacyOverlap(input:Readonly<{
  partition:string;snapshot:string;start:number;end:number;deadline:number;now:()=>number;
  page:(q:Readonly<{partition:string;snapshot:string;startBefore:number;after:string|null;limit:number}>,signal:AbortSignal)=>
    Promise<{partition:string;snapshot:string;rows:readonly ScanRow[];next:string|null;exhausted:boolean}>;
}>,caller:AbortSignal) {
  const at=input.now(),initial=input.deadline-at;
  if(!valid(at)||!valid(input.start)||!valid(input.end)||input.end<=input.start||
      !valid(initial)||initial>30_000||caller.aborted)throw Error("Invalid overlap observation");
  const signal=AbortSignal.any([caller,AbortSignal.timeout(initial)]);
  let after:string|null=null, matches=0;
  const cursors=new Set<string>(), seen=new Set<string>();
  for(let count=1;count<=maxPages;count++){
    if(signal.aborted||input.now()>=input.deadline)throw Error("Incomplete overlap observation");
    const page: Awaited<ReturnType<typeof input.page>>=await waitDispatch(input.page({partition:input.partition,snapshot:input.snapshot,startBefore:input.end,after,limit:100},signal),signal);
    if(signal.aborted||input.now()>=input.deadline||page.partition!==input.partition||page.snapshot!==input.snapshot||
        !Array.isArray(page.rows)||page.rows.length>100)throw Error("Invalid overlap page");
    for(const row of page.rows){
      if(typeof row.id!=="string"||!row.id||seen.has(row.id)||row.start>=input.end)throw Error("Invalid overlap row");
      seen.add(row.id);
      if(directIntervalsIntersect(input.start,input.end,row.start,row.end))matches++;
    }
    if(page.exhausted===true&&page.next===null)return {matches,scannedPages:count,exhausted:true} as const;
    if(page.exhausted!==false||typeof page.next!=="string"||!page.next||cursors.has(page.next)||!page.rows.length)throw Error("Incomplete overlap observation");
    cursors.add(page.next);after=page.next;
  }
  throw Error("Incomplete overlap observation");
}
