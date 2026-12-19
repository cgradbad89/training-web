import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {createDirectPrivateExecution,directPrivateStageTarget} from "../directPrivateExecution.server";
import type {DirectExecutionPin} from "../directCutoverGuard.server";
const at=Date.UTC(2026,11,17),start=at-3600_000;
const pin:DirectExecutionPin={start,end:start+60_000,deadline:at+1000,partition:"fixture",snapshot:"snapshot",retirementDigest:"rules",
  committedThrough:at,reconciledThrough:at,evidenceDigest:"signed",command:{ownerUid:"owner",accountLineage:"lineage",epoch:"epoch",activityId:"123",
    workoutStartMs:start,requestId:"request",dispatchId:"dispatch",executionTarget:"fixture",deadline:at+1000}};
const signal=new AbortController().signal;
function fixture(elapsed:number,lose=false,v2=false){
  const bytes=Buffer.from(JSON.stringify({version:v2?2:1,type:"outdoor-running",
    workoutRef:createHash("sha256").update("training-web-private-workout-v1\0"+"123").digest("hex"),
    startUtc:new Date(start).toISOString(),elapsedSeconds:elapsed,timerSeconds:55,recordedDistanceM:v2?3218.688:100,
    ...(v2?{fastestMile:{computationVersion:2,normalizedSha256:"b".repeat(64),pointCount:601,seconds:400}}:{})}));
  type Ports=NonNullable<Parameters<typeof createDirectPrivateExecution>[0]>;
  let row:Awaited<ReturnType<Ports["readReceipt"]>>, stages=0,publishes=0;
  const exactPin = v2 ? { ...pin, end: start + 1200_000 } : pin;
  const target=directPrivateStageTarget(exactPin);
  const object={bucket:target.bucket,key:target.key,generation:"1",digest:createHash("sha256").update(bytes).digest("hex")};
  let wrong:"bucket"|"key"|"binding"|undefined;
  const ports:Ports={now:()=>at,stageOnce:async()=>{stages++;return {...object,
    ...(wrong==="bucket"?{bucket:"wrong"}:wrong==="key"?{key:"wrong"}:{})};},
    readStage:async requested=>{expect(requested).toEqual(object);return {...object,bytes};},
    settleStageOnce:async(_pin,receipt)=>{row=receipt;return true;},readReceipt:async()=>row&&wrong==="binding"?{...row,binding:"wrong"}:row,
    publishPreparedOnce:async(_pin,receipt)=>{publishes++;row={...receipt,state:"accepted",acceptedAt:at};if(lose)throw Error("lost ACK");}};
  return {pin:exactPin,make:()=>createDirectPrivateExecution(ports),counts:()=>[stages,publishes],row:()=>row, wrong:(value:typeof wrong)=>{wrong=value;}};
}
it("uses actual canonical private codec, settles and publishes each exact generation once",async()=>{
  const f=fixture(60),x=f.make(),proof=await x.acquireOnce(pin,signal);
  expect(proof?.end).toBe(pin.end);
  expect(await x.publishOnce(pin,proof!,signal)).toEqual({status:"completed"});
  expect(await f.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(f.counts()).toEqual([1,1]);
});
it("holds decoded interval mismatch without visible writes or reissue",async()=>{
  const f=fixture(61);
  expect(await f.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(f.row()?.state).toBe("held");
  expect(await f.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(f.counts()).toEqual([1,0]);
});
it("returns pending on lost publication ack and does not replay or assume no write",async()=>{
  const f=fixture(60,true),x=f.make(),proof=(await x.acquireOnce(pin,signal))!;
  expect(await x.publishOnce(pin,proof,signal)).toEqual({status:"pending"});
  expect(await x.publishOnce(pin,proof,signal)).toEqual({status:"review"});
  expect(f.row()?.state).toBe("accepted");
  expect(await f.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(f.counts()).toEqual([1,1]);
});

it("rejects incorrect bucket/key or a durable receipt not bound to this evidence before publish",async()=>{
  for(const issue of ["bucket","key"] as const) {
    const f=fixture(60);f.wrong(issue);
    expect(await f.make().acquireOnce(pin,signal)).toBeUndefined();
    expect(f.counts()).toEqual([1,0]);
  }
  const f=fixture(60),x=f.make(),proof=(await x.acquireOnce(pin,signal))!;
  f.wrong("binding");
  expect(await x.publishOnce(pin,proof,signal)).toEqual({status:"review"});
  expect(f.counts()).toEqual([1,0]);
});

it("rejects V2 before preparation", async () => {
  const f = fixture(1200, false, true);
  const worker = f.make();
  const proof = await worker.acquireOnce(f.pin, signal);
  expect(proof).toBeUndefined();
  expect(f.counts()).toEqual([1,0]);
});
