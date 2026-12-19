// @vitest-environment node
import { generateKeyPairSync } from "node:crypto";
import { expect,it,vi } from "vitest";
import { createDirectPrivateWorkerComposition } from "../directPrivateWorkerComposition.server";

it("does not touch any private port before trusted auth or after a lost reservation acknowledgement",async()=>{
  const now=Date.UTC(2026,11,17),deadline=now+1000,start=now-100000;
  const approved={start,end:start+60000,deadline,partition:"fixture",snapshot:"fixture",retirementDigest:"fixture",
    committedThrough:now,reconciledThrough:now,evidenceDigest:"fixture",command:{ownerUid:"owner",accountLineage:"lineage",epoch:"epoch",
      activityId:"123",workoutStartMs:start,requestId:"request",dispatchId:"dispatch",executionTarget:"fixture",deadline}};
  const signal=new AbortController().signal;
  const authorized=vi.fn(async()=>false),token=vi.fn(async()=>"synthetic"),
    read=vi.fn(async()=>Response.json({}, {status:404})),write=vi.fn(async()=>{throw Error("lost ACK");});
  const resolve=vi.fn(),normalize=vi.fn(),provider=vi.fn(),secret=vi.fn(),objectToken=vi.fn();
  const {publicKey}=generateKeyPairSync("ed25519");
  const worker=createDirectPrivateWorkerComposition({approved,authorized,
    firestore:{now:()=>now,token,read,writeFixture:write},
    meter:{authority:publicKey,resolve,normalize,provider,secret},
    object:{cutoff:deadline,now:()=>now,getFirestoreToken:objectToken,getGcsCreateToken:()=>objectToken(),getGcsReadToken:()=>objectToken(),
      readRequest:vi.fn()}});
  expect(await worker.acquireOnce(approved,signal)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();expect(token).not.toHaveBeenCalled();
  authorized.mockResolvedValueOnce(true);
  expect(await worker.acquireOnce(approved,signal)).toBeUndefined();
  expect(write).toHaveBeenCalledOnce();
  expect(resolve).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();expect(objectToken).not.toHaveBeenCalled();
});
