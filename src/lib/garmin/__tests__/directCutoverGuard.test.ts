import {generateKeyPairSync,sign} from "node:crypto";
import {expect,it,vi} from "vitest";
import {createDirectCutoverGuard,directCutoverEvidenceBytes,directIntervalsIntersect,scanDirectLegacyOverlap} from "../directCutoverGuard.server";
const at=Date.UTC(2026,11,15), start=at-2*3600_000;
const policy={ownerUid:"owner",accountLineage:"fixture",epoch:"epoch",executionTarget:"target",cutover:start,partition:"owner-legacy",snapshot:"a".repeat(64),retirementDigest:"b".repeat(64)};
const c={...policy,activityId:"123",workoutStartMs:start,requestId:"request",dispatchId:"dispatch",deadline:at+3000};
const receipt={command:c,cutover:start,end:start+3600_000,partition:policy.partition,snapshot:policy.snapshot,retirementDigest:policy.retirementDigest,
  committedThrough:start+3600_000,reconciledThrough:start+3600_000,scannedPages:3,exhausted:true,
  matches:0,complete:true,issuedAt:at-1000,expiresAt:at+2000};
const {publicKey,privateKey}=generateKeyPairSync("ed25519");
const signal=new AbortController().signal;
it("holds wrong history, incomplete/overlap evidence and wrong selected owner/identity before downstream admission",async()=>{
  const dispatch=vi.fn(async()=>({status:"completed"} as const));
  for(const selected of [
    {...receipt,matches:1},{...receipt,complete:false},{...receipt,reconciledThrough:start},{...receipt,expiresAt:at},
    {...receipt,snapshot:"c".repeat(64)},{...receipt,exhausted:false},{...receipt,command:{...c,activityId:"124"}},
  ]) {
    const guard=createDirectCutoverGuard({policy,anchor:publicKey, now:()=>at,executor:{acquireOnce:dispatch as never,publishOnce:vi.fn()},
      evidence:async()=>({receipt:selected,signature:sign(null,directCutoverEvidenceBytes(selected),privateKey)})});
    expect(await guard(c,signal)).toEqual({status:"review"});
    expect(await guard({...c,workoutStartMs:start-1},signal)).toEqual({status:"review"});
  }
  expect(dispatch).not.toHaveBeenCalled();
});
it("pins the no-overlap authority, closes default and limits downstream to signed expiry", async()=>{
  let now=at;
  const dispatch=vi.fn(async()=>{now=receipt.expiresAt;return undefined;});
  expect(await createDirectCutoverGuard()(c,signal)).toEqual({status:"review"});
  const guard=createDirectCutoverGuard({policy,anchor:publicKey,now:()=>now,executor:{acquireOnce:dispatch as never,publishOnce:vi.fn()},
    evidence:async()=>({receipt,signature:sign(null,directCutoverEvidenceBytes(receipt),privateKey)})});
  expect(await guard(c,signal)).toEqual({status:"pending"});
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({deadline:receipt.expiresAt,end:receipt.end,snapshot:policy.snapshot}),expect.any(AbortSignal));
});

it("tests exact half-open intervals, including arbitrarily old spans and starts later in a long walk",()=>{
  expect(directIntervalsIntersect(start,receipt.end,start-14*86_400_000,start+1)).toBe(true);
  expect(directIntervalsIntersect(start,receipt.end,start+45*60_000,receipt.end+1)).toBe(true);
  expect(directIntervalsIntersect(start,receipt.end,start-10000,start)).toBe(false);
  expect(directIntervalsIntersect(start,receipt.end,receipt.end,receipt.end+1)).toBe(false);
});
it("bounds an observer that ignores the abort signal, with no dispatch",async()=>{
  const dispatch=vi.fn();
  const controller=new AbortController();
  const guard=createDirectCutoverGuard({policy,anchor:publicKey,now:()=>at,executor:{acquireOnce:dispatch as never,publishOnce:vi.fn()},
    evidence:()=>new Promise(()=>{})});
  const result=guard(c,controller.signal);controller.abort();
  expect(await result).toEqual({status:"review"});expect(dispatch).not.toHaveBeenCalled();
});
it("exhausts the sealed partition query without a historic lower bound or cursor fallback",async()=>{
  const page=vi.fn(async (q:{after:string|null;startBefore:number})=>{
    expect(q.startBefore).toBe(receipt.end);
    expect(q).not.toHaveProperty("startAfter");
    return {partition:policy.partition,snapshot:policy.snapshot,rows:q.after===null?
      [{id:"older",start:start-100_000_000,end:start+1}]:[{id:"inside",start:start+45*60_000,end:receipt.end+1}],
      next:q.after===null?"continue":null,exhausted:q.after!==null};
  });
  const args={partition:policy.partition,snapshot:policy.snapshot,start,end:receipt.end,deadline:at+1000,now:()=>at,page};
  expect(await scanDirectLegacyOverlap(args,signal)).toEqual({matches:2,scannedPages:2,exhausted:true});
  await expect(scanDirectLegacyOverlap({...args,page:async()=>({partition:policy.partition,snapshot:policy.snapshot,
    rows:[],next:null,exhausted:false})},signal)).rejects.toThrow("Incomplete");
});
it("keeps the signed proof pinned through actual acquired identity and does not publish mismatched decoded end",async()=>{
  const publishOnce=vi.fn(async()=>({status:"completed"} as const));
  type Config=NonNullable<Parameters<typeof createDirectCutoverGuard>[0]>;
  const run=(end:number)=>createDirectCutoverGuard({policy,anchor:publicKey,now:()=>at,
    evidence:async()=>({receipt,signature:sign(null,directCutoverEvidenceBytes(receipt),privateKey)}),
    executor:{acquireOnce:async(pin)=>{
      expect(pin.snapshot).toBe(policy.snapshot);
      expect(pin.retirementDigest).toBe(policy.retirementDigest);
      return {activityId:c.activityId,start:c.workoutStartMs,end,artifact:{},evidenceDigest:pin.evidenceDigest};
    },publishOnce} } satisfies Config)(c,signal);
  expect(await run(receipt.end+1)).toEqual({status:"review"});
  expect(publishOnce).not.toHaveBeenCalled();
  expect(await run(receipt.end)).toEqual({status:"completed"});
  expect(publishOnce).toHaveBeenCalledOnce();
});
