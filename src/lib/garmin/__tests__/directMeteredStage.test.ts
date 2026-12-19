// @vitest-environment node
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {expect,it,vi} from "vitest";
import {createDirectMeteredStage,directBudgetApprovalBytes} from "../directMeteredStage.server";
import {durableProviderAuthorityDigest} from "../../../../tools/garmin-private-worker/durableImportBudget.mts";
import type {DirectExecutionPin} from "../directCutoverGuard.server";
import type {PrivateWorkoutProviderPin} from "../privateWorkoutProvider.server";
import type {PrivateImportStore,ImportPin} from "../../../../tools/garmin-private-worker/durableImport.mts";
const now=Date.UTC(2026,11,17);
const pin:DirectExecutionPin={start:now-100000,end:now-60000,deadline:now+10000,partition:"fixture",snapshot:"fixture",retirementDigest:"rules",
  committedThrough:now,reconciledThrough:now,evidenceDigest:"proof",command:{ownerUid:"owner",accountLineage:"lineage",epoch:"epoch",
    activityId:"123",workoutStartMs:now-100000,requestId:"request",dispatchId:"dispatch",executionTarget:"fixture",deadline:now+10000}};
const {publicKey,privateKey}=generateKeyPairSync("ed25519");
it("signs exact owner/target/budget scope; no secret or provider without a definite durable receipt",async()=>{
  const provider:PrivateWorkoutProviderPin={authority:{uid:"owner",accountKey:"lineage",namespace:"garmin-direct-private",category:"workouts",
    policyVersion:"epoch",workerKey:"fixture",fence:1,executionId:"dispatch"},activityId:"123",credentialVersion:"version",
    credentialDigest:createHash("sha256").update("synthetic").digest("hex"),garminAccountDigest:"b".repeat(64),
    continuityKey:Buffer.alloc(32,2),keyExpiresAt:now+20000,cutoff:pin.deadline,maxAttempts:4,maxBytes:1024};
  const importPin:ImportPin={owner:"owner",account:"lineage",workout:"123",command:"request",dispatch:"dispatch",cutoff:pin.deadline,
    acquisition:{authorityDigest:durableProviderAuthorityDigest(provider),steps:["associated","detail","fit","token"]}};
  const base={provider,importPin};
  const grant={...base,signature:sign(null,directBudgetApprovalBytes(pin,base),privateKey)};
  const secret=vi.fn(), send=vi.fn(), upload=vi.fn(), inspected=vi.fn();
  const store={run:async(_owner:unknown,_write:unknown,run:(tx:unknown)=>Promise<unknown>)=>{
    inspected();
    return run({readReceipt:async()=>null,readDispatch:async()=>null,readWitness:async()=>null,readAcquisitionBudget:async()=>null});
  }} as unknown as PrivateImportStore;
  const stage=createDirectMeteredStage({authority:publicKey,now:()=>now,resolve:async()=>grant,storeFor:()=>store,
    provider:send,secret,stageSealed:upload,normalize:async meter=>{
      await meter.credentials.read(provider.authority,provider.credentialVersion);
      return Uint8Array.of(1);
    }});
  const s=new AbortController().signal;
  expect(await stage(pin,s)).toBeUndefined();
  expect(await stage({...pin,evidenceDigest:"wrong-proof"},s)).toBeUndefined();
  expect(inspected).toHaveBeenCalledOnce();expect(secret).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();expect(upload).not.toHaveBeenCalled();
});
