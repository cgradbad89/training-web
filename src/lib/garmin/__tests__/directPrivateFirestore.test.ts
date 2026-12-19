// @vitest-environment node
import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {createDirectPrivateFirestore} from "../directPrivateFirestore.server";
import {directPrivateStageTarget} from "../directPrivateExecution.server";
import type {DirectExecutionPin} from "../directCutoverGuard.server";
const at=Date.UTC(2026,11,17),start=at-3600_000;
const pin:DirectExecutionPin={start,end:start+60_000,deadline:at+10000,partition:"fixture",snapshot:"snapshot",retirementDigest:"rules",
  committedThrough:at,reconciledThrough:at,evidenceDigest:"signed",command:{ownerUid:"owner",accountLineage:"lineage",epoch:"epoch",activityId:"123",
    workoutStartMs:start,requestId:"request",dispatchId:"dispatch",executionTarget:"fixture",deadline:at+10000}};
const signal=new AbortController().signal;
function fixture(loss?:number, acceptedTime?:string, metered=false, bypass=false) {
  const target=directPrivateStageTarget(pin);
  const url="https://firestore.googleapis.com/v1/projects/malignant-metro/databases/training-garmin-private/documents";
  const bytes=Buffer.from(JSON.stringify({version:1,type:"outdoor-running",
    workoutRef:createHash("sha256").update("training-web-private-workout-v1\0"+"123").digest("hex"),
    startUtc:new Date(start).toISOString(),elapsedSeconds:60,timerSeconds:55,recordedDistanceM:100}));
  const object={bucket:target.bucket,key:target.key,generation:"1",digest:createHash("sha256").update(bytes).digest("hex")};
  let record:{name:string;fields:unknown;updateTime:string;createTime:string}|undefined, commits=0,stages=0;
  const make=()=>createDirectPrivateFirestore({ownerUid:"owner",now:()=>at+100,token:async()=>"generated",
    read:async input=>{
      expect(input).toBe(url+"/garminDirectClaims/"+target.claim);
      return record?Response.json(record):Response.json({}, {status:404});
    },
    writeFixture:async (input,init)=>{
      expect(input).toBe(url+":commit");
      const {writes:[write]}=JSON.parse(String(init.body));
      expect(write.currentDocument).toEqual(record?{updateTime:record.updateTime}:{exists:false});
      commits++;
      const updateTime=commits===16&&acceptedTime?acceptedTime:new Date(at+commits).toISOString();
      record={...write.update,updateTime,createTime:record?.createTime??updateTime};
      if(loss===commits)throw Error("lost ACK");
      return Response.json({commitTime:updateTime,writeResults:[{updateTime}]});
    },
    stagePrivate:async(_p,signal,budgetFor)=>{
      if(!bypass){
        const {createDurableImportBudget,durableProviderAuthorityDigest}=await import("../../../../tools/garmin-private-worker/durableImportBudget.mts");
        const expected={authority:{uid:"owner",accountKey:"lineage",namespace:"garmin-direct-private",category:"workouts" as const,
          policyVersion:"epoch",workerKey:"fixture",fence:1,executionId:"dispatch"},activityId:"123",
          credentialVersion:"fixture",garminAccountDigest:"a".repeat(64),maxAttempts:4,maxBytes:1000,cutoff:pin.deadline};
        const approval={owner:"owner",account:"lineage",workout:"123",command:"request",dispatch:"dispatch",cutoff:pin.deadline,
          acquisition:{authorityDigest:durableProviderAuthorityDigest(expected),steps:["associated","detail","fit","token"] as const}};
        const budget=createDurableImportBudget({pin:approval,expected,store:budgetFor(approval),now:()=>at+100});
        for(const step of ["token","detail","associated","fit"] as const){
          if(!await budget.reserve(expected,step,signal))return;
          if(metered){stages++;return;}
          if(!await budget.debitBytes(expected,step,1,signal) || !await budget.complete?.(expected,step,1,signal))return;
        }
        if(!await budget.seal(bytes,signal) || !budget.acknowledgedSeal(bytes))return;
      }
      stages++;return object;
    },
    readPrivate:async requested=>{expect(requested).toEqual(object);return {...object,bytes};},
  });
  return {make,state:()=>[stages,commits],record:()=>record};
}
it("uses one physically named claim, acknowledged meter and CAS writes and no replay sends across recreation",async()=>{
  const f=fixture(),x=f.make(),proof=await x.acquireOnce(pin,signal);
  expect(proof).toBeDefined();
  expect(await x.publishOnce(pin,proof!,signal)).toEqual({status:"completed"});
  expect(await f.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(f.state()).toEqual([1,16]);
});
it("lost reservation acknowledgment never dispatches stage, lost acceptance remains private and never reissues",async()=>{
  const uncertain=fixture(1);
  expect(await uncertain.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(await uncertain.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(uncertain.state()).toEqual([0,1]);
  const late=fixture(16),worker=late.make(),proof=(await worker.acquireOnce(pin,signal))!;
  expect(await worker.publishOnce(pin,proof,signal)).toEqual({status:"pending"});
  expect(JSON.stringify(late.record())).toContain("accepted");
  expect(await late.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(late.state()).toEqual([1,16]);
});

it("only projects exact provider commit time strictly before cutoff; late, boundary and malformed remain private",async()=>{
  for(const persisted of [new Date(pin.deadline).toISOString(),new Date(pin.deadline+1).toISOString(),"not-provider-time"]){
    const f=fixture(undefined,persisted),x=f.make(),proof=(await x.acquireOnce(pin,signal))!;
    expect(await x.publishOnce(pin,proof,signal)).toEqual({status:"pending"});
    expect(await f.make().readAuthorizedAcceptance(pin,signal)).toBeUndefined();
    expect(await f.make().acquireOnce(pin,signal)).toBeUndefined();
    expect(f.state()).toEqual([1,16]);
  }
  const f=fixture(16,new Date(at).toISOString().replace(".000Z",".000000001Z")),x=f.make();
  const proof=(await x.acquireOnce(pin,signal))!;
  expect(await x.publishOnce(pin,proof,signal)).toEqual({status:"pending"});
  expect(await f.make().readAuthorizedAcceptance(pin,signal)).toMatchObject({commitRevision:new Date(at).toISOString().replace(".000Z",".000000001Z")});
});

it("atomically debits an admitted direct claim, but a lost debit never grants a send across restart",async()=>{
  const clean=fixture(undefined,undefined,true);
  expect(await clean.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(clean.state()).toEqual([1,2]);
  const uncertain=fixture(2,undefined,true);
  expect(await uncertain.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(await uncertain.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(uncertain.state()).toEqual([0,2]);
  expect(JSON.stringify(uncertain.record())).toContain("attempts");
});

it("durable transition rejects a staged artifact without an exact acknowledged seal",async()=>{
  const bypass=fixture(undefined,undefined,false,true);
  expect(await bypass.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(bypass.state()).toEqual([1,1]);
  const lost=fixture(14);
  expect(await lost.make().acquireOnce(pin,signal)).toBeUndefined();
  expect(lost.state()).toEqual([0,14]);
  expect(await lost.make().acquireOnce(pin,signal)).toBeUndefined();
});
