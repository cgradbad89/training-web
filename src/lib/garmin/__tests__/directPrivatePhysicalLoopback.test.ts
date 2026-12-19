// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { expect,it } from "vitest";
import { createDirectPrivateFirestore } from "../directPrivateFirestore.server";
import { directPrivateStageTarget } from "../directPrivateExecution.server";
import type {DirectExecutionPin} from "../directCutoverGuard.server";
import { createDurableImportBudget, durableProviderAuthorityDigest } from "../../../../tools/garmin-private-worker/durableImportBudget.mts";

it.skipIf(process.env.TW_GARMIN_LOOPBACK_E2E!=="1")("physically fences one generated claim across restart with exact immutable local artifact",async()=>{
  const phase=process.env.TW_GARMIN_DIRECT_PHASE;
  const file=process.env.TW_GARMIN_RESTART_STATE;
  if (!file?.startsWith("/tmp/garmin-direct-rehearsal-") || !["crash","restart"].includes(phase??"")) throw Error("Unsafe fixture");
  if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:19581" || process.env.METADATA_SERVER_DETECTION !== "none") {
    throw Error("Unsafe fixture emulator");
  }
  const at = Number(process.env.TW_GARMIN_DIRECT_FIXTURE_MS);
  if (!Number.isSafeInteger(at) || at > Date.now() || Date.now() - at >= 60_000) throw Error("Unsafe fixture clock");
  const start = at - 3_600_000, deadline = at + 60_000;
  const pin:DirectExecutionPin={start,end:start+60_000,deadline,partition:"fixture",snapshot:"snapshot",retirementDigest:"rules",
    committedThrough:at,reconciledThrough:at,evidenceDigest:"signed",command:{ownerUid:"synthetic-owner",accountLineage:"fixture",epoch:"epoch",activityId:"123",
      workoutStartMs:start,requestId:"request",dispatchId:"dispatch",executionTarget:"fixture",deadline}};
  const target=directPrivateStageTarget(pin);
  const sha=(b:Buffer|string)=>createHash("sha256").update(b).digest("hex");
  const bytes=Buffer.from(JSON.stringify({version:1,type:"outdoor-running",workoutRef:sha("training-web-private-workout-v1\0"+"123"),
    startUtc:new Date(start).toISOString(),elapsedSeconds:60,timerSeconds:55,recordedDistanceM:100}));
  const object={bucket:target.bucket,key:target.key,generation:"1",digest:sha(bytes)};
  const original="projects/malignant-metro/databases/training-garmin-private/documents";
  const demo="projects/demo-tw-garmin-hosted/databases/garmin-enrolled-synthetic/documents";
  const suffix="/garminDirectClaims/"+target.claim;
  const local="http://127.0.0.1:19581/v1/";
  const logical="https://firestore.googleapis.com/v1/";
  let writes=0,stage=0, observed: number | undefined;
  const now = () => observed ?? Date.now();
  const read:typeof fetch=async(input,init)=>{
    expect(input).toBe(logical+original+suffix);
    const r=await fetch(local+demo+suffix,{redirect:"error",signal:init?.signal});
    if(!r.ok)return r;
    const got=await r.json();expect(got.name).toBe(demo+suffix);
    return Response.json({...got,name:original+suffix});
  };
  const run=createDirectPrivateFirestore({ownerUid:pin.command.ownerUid,now,token:async()=>"fixture-only",read,
    async writeFixture(url,init){
      expect(url).toBe(logical+original+":commit");
      const body=JSON.parse(String(init.body));expect(body.writes).toHaveLength(1);
      const w=body.writes[0];expect(w.update.name).toBe(original+suffix);
      w.update.name=demo+suffix;
      const remote=await fetch(local+demo+":commit",{method:"POST",body:JSON.stringify(body),headers:{"Content-Type":"application/json"},
        signal:init.signal,redirect:"error"});
      expect(remote.ok).toBe(true);writes++;
      if (phase==="crash"&&JSON.parse(w.update.fields.payload.stringValue).state==="accepted") {
        const ack = await remote.clone().json();
        expect(writes).toBe(16); // reserve, four reserve/debit/complete sets, seal, prepared, accepted
        expect(ack.writeResults).toEqual([{ updateTime: ack.commitTime }]);
        writeFileSync(file+".physical", JSON.stringify({ writes, revision: ack.commitTime, digest: object.digest }),
          {flag:"wx",mode:0o600});
        process.kill(process.pid,"SIGKILL"); // The worker never receives the accepted commit acknowledgment.
      }
      return remote;
    },
    async stagePrivate(_pin, signal, budgetFor) {
      expect(phase).toBe("crash");
      const command = pin.command;
      const expected = { authority: { uid: command.ownerUid, accountKey: command.accountLineage, namespace: "garmin-direct-private",
        category: "workouts" as const, policyVersion: command.epoch, workerKey: command.executionTarget, fence: 1,
        executionId: command.dispatchId }, activityId: command.activityId, credentialVersion: "fixture",
        garminAccountDigest: sha("fixture-account"), maxAttempts: 4, maxBytes: 1024, cutoff: deadline };
      const importPin = { owner: command.ownerUid, account: command.accountLineage, workout: command.activityId,
        command: command.requestId, dispatch: command.dispatchId, cutoff: deadline,
        acquisition: { authorityDigest: durableProviderAuthorityDigest(expected),
          steps: ["associated", "detail", "fit", "token"] as const } };
      const budget = createDurableImportBudget({ pin: importPin, expected, store: budgetFor(importPin), now });
      for (const step of ["token", "detail", "associated", "fit"] as const) {
        expect(await budget.reserve(expected, step, signal)).toBe(true);
        expect(await budget.debitBytes(expected, step, 1, signal)).toBe(true);
        expect(await budget.complete?.(expected, step, 1, signal)).toBe(true);
      }
      expect(await budget.seal(bytes, signal)).toBe(true);
      expect(budget.acknowledgedSeal(bytes)).toMatch(/^[a-f0-9]{64}$/);
      stage++;
      writeFileSync(file+".artifact", bytes, {flag:"wx",mode:0o600});
      return object;
    },
    async readPrivate(requested){expect(requested).toEqual(object);return {...object,bytes:readFileSync(file+".artifact")};},
  });
  const signal=new AbortController().signal;
  if(phase==="crash"){
    const proof=await run.acquireOnce(pin,signal);expect(proof).toBeDefined();expect(stage).toBe(1);
    await run.publishOnce(pin,proof!,signal);
    throw Error("Expected crash after accepted claim commit");
  }
  const marker = JSON.parse(readFileSync(file+".physical","utf8"));
  expect(readFileSync(file+".artifact")).toEqual(bytes);
  const snapshot=await (await read(logical+original+suffix)).json();
  expect(marker).toEqual({ writes: 16, revision: snapshot.updateTime, digest: object.digest });
  const receipt=JSON.parse(snapshot.fields.payload.stringValue);
  expect(receipt).toMatchObject({...object,claim:target.claim,binding:target.binding,state:"accepted",
    budget:{closed:true,bytes:4,seal:{bytes:bytes.byteLength,digest:object.digest}}});
  expect(receipt).not.toHaveProperty("acceptedAt");
  const witness=await run.readAuthorizedAcceptance?.(pin,signal);
  expect(witness?.commitRevision).toBe(snapshot.updateTime);
  expect(witness?.acceptedAt).toBe(Date.parse(snapshot.updateTime));
  expect(witness!.acceptedAt!).toBeLessThan(pin.deadline);
  observed=Date.parse(snapshot.updateTime)-1;
  expect(await run.readAuthorizedAcceptance?.(pin,signal)).toBeUndefined();
  observed=undefined;
  expect(await run.acquireOnce(pin,signal)).toBeUndefined();
  expect(await run.acquireOnce({...pin,command:{...pin.command,requestId:"distinct"}},signal)).toBeUndefined();
  const after=await (await read(logical+original+suffix)).json();
  expect(after.updateTime).toBe(snapshot.updateTime);
  expect(writes).toBe(0);expect(stage).toBe(0);
},15000);
