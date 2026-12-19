import {createHash} from "node:crypto";
import type {DirectExecutionPin,DirectExecutor} from "./directCutoverGuard.server";
import {decodeCompactWorkout} from "../../../tools/garmin-private-worker/compactWorkoutEnvelope.mts";

const bucket="malignant-metro-training-garmin-private";
type ObjectPin=Readonly<{bucket:string;key:string;generation:string;digest:string;created?:{seconds:number;nanoseconds:number}}>;
type Receipt=ObjectPin & Readonly<{binding:string; claim:string; proof:DirectExecutionPin;state:"held"|"prepared"|"accepted";acceptedAt?:number}>;
type Ports=Readonly<{
  now?:()=>number;
  /** Durable canonical reservation, private acquisition/staging only. Existing
   * one-shot worker publishes as part of import and cannot be plugged in here. */
  stageOnce:(pin:DirectExecutionPin,s:AbortSignal)=>Promise<ObjectPin|undefined>;
  /** Revisits exact durable private artifact (not output inferred from receipt). */
  readStage:(object:ObjectPin,s:AbortSignal,pin:DirectExecutionPin)=>Promise<(ObjectPin & {bytes:Uint8Array})|undefined>;
  settleStageOnce:(pin:DirectExecutionPin,receipt:Receipt,s:AbortSignal)=>Promise<boolean>;
  readReceipt:(pin:DirectExecutionPin,s:AbortSignal)=>Promise<Receipt|undefined>;
  /** Single attempt, durable precondition on exact prepared generation/digest. */
  publishPreparedOnce:(pin:DirectExecutionPin,receipt:Receipt,s:AbortSignal)=>Promise<void>;
}>;
const sha=(bytes:Uint8Array|string)=>createHash("sha256").update(bytes).digest("hex");
const generation=/^[1-9][0-9]{0,29}$/;

export function directPrivateStageTarget(pin:DirectExecutionPin) {
  const c=pin.command;
  const claim=sha(JSON.stringify(["direct-active-garmin-claim-v1",c.ownerUid,c.accountLineage,c.activityId]));
  const binding=sha(JSON.stringify(["direct-proof-v1",claim,c.ownerUid,c.accountLineage,c.activityId,c.epoch,c.requestId,c.dispatchId,
    c.executionTarget,c.workoutStartMs,c.deadline,pin.start,pin.end,pin.deadline,pin.partition,pin.snapshot,pin.retirementDigest,
    pin.committedThrough,pin.reconciledThrough,pin.evidenceDigest]));
  return {bucket,key:"private-import/"+binding,claim,binding};
}
const digest=/^[a-f0-9]{64}$/;
const sameObject=(a:ObjectPin,b:ObjectPin)=>a.bucket===b.bucket&&a.key===b.key&&a.generation===b.generation&&a.digest===b.digest&&a.created?.seconds===b.created?.seconds&&a.created?.nanoseconds===b.created?.nanoseconds;
function exactReceipt(row:Receipt,expected:Receipt){
  return sameObject(row,expected)&&row.binding===expected.binding&&row.claim===expected.claim&&
    directPrivateStageTarget(row.proof).binding===expected.binding;
}

export function createDirectPrivateExecution(ports?:Ports):DirectExecutor {
  const authority=new WeakMap<object,{pin:DirectExecutionPin;receipt:Receipt}>();
  const now=ports?.now??Date.now;
  const open=(p:DirectExecutionPin,s:AbortSignal)=>!s.aborted&&Number.isSafeInteger(now())&&now()<p.deadline;
  const end=(pin:DirectExecutionPin,bytes:Uint8Array)=>{
    // Canonical codec checks exact Garmin identity, start, and byte shape.
    const decoded=decodeCompactWorkout({workoutId:pin.command.activityId,startMs:pin.start},bytes);
    const milliseconds=Math.round(decoded.elapsedSeconds*1000);
    const actual=Date.parse(decoded.startUtc)+milliseconds;
    if(!Number.isSafeInteger(actual)||actual<=pin.start)throw Error("Invalid direct interval");
    return actual;
  };
  return {
    async acquireOnce(pin,s){
      if(!ports||!open(pin,s))return;
      try {
        if(await ports.readReceipt(pin,s) || !open(pin,s))return; // never create a second staged attempt
        const target=directPrivateStageTarget(pin);
        const privateStage=await ports.stageOnce(pin,s);
        if(!privateStage||!open(pin,s)||privateStage.bucket!==target.bucket||privateStage.key!==target.key||
            !generation.test(privateStage.generation)||!digest.test(privateStage.digest))return;
        const object=Object.freeze({bucket:target.bucket,key:target.key,generation:privateStage.generation,digest:privateStage.digest,...(privateStage.created?{created:privateStage.created}:{})});
        const observed=await ports.readStage(object,s,pin);
        if(!observed||!open(pin,s)||!sameObject(object,observed)||sha(observed.bytes)!==object.digest)return;
        const actual=end(pin,observed.bytes);
        const receipt=Object.freeze({...object,binding:target.binding,claim:target.claim,proof:pin,state:actual===pin.end?"prepared":"held"} as const);
        if(!await ports.settleStageOnce(pin,receipt,s)||!open(pin,s)||receipt.state!=="prepared")return;
        const proof=Object.freeze({activityId:pin.command.activityId,start:pin.start,end:actual,evidenceDigest:pin.evidenceDigest,artifact:receipt});
        authority.set(proof,{pin,receipt});
        return proof;
      }catch{return;}
    },
    async publishOnce(pin,proof,s){
      const expected=authority.get(proof);
      authority.delete(proof);
      if(!ports||!expected||expected.pin!==pin||!open(pin,s))return {status:"review"};
      try{
        const row=await ports.readReceipt(pin,s);
        if(!row||row.state!=="prepared"||!exactReceipt(row,expected.receipt)||!open(pin,s))return {status:"review"};
        await ports.publishPreparedOnce(pin,row,s);
        if(!open(pin,s))return {status:"pending"};
        const result=await ports.readReceipt(pin,s);
        return open(pin,s)&&result?.state==="accepted"&&exactReceipt(result,row)&&
          Number.isSafeInteger(result.acceptedAt)&&result.acceptedAt!>0&&result.acceptedAt!<pin.deadline&&result.acceptedAt!<=now()?{status:"completed"}:{status:"pending"};
      }catch{return {status:"pending"};}
    },
  };
}
