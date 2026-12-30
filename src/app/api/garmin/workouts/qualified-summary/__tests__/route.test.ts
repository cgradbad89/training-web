// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { GET, dynamic } from "../route";
import type { QualifiedWorkoutSummary } from "@/lib/garmin/qualifiedWorkoutSummary";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { createQualifiedWorkoutSummaryGET, qualifiedWorkoutDisplayApprovalBytes,
  type QualifiedWorkoutDisplayApproval } from "@/lib/garmin/qualifiedWorkoutSummaryRoute.server";
import { createQualifiedPrivateWorkoutSummary } from "../../../../../../../tools/garmin-private-worker/qualifiedPrivateWorkoutSummary.mts";
import type { ImportStatus } from "../../../../../../../tools/garmin-private-worker/durableImport.mts";

const range = Date.UTC(2026, 11, 15, 14);
const ownerUid = "synthetic-owner";
const activity = "9223372036854775806";
const signedRef = "existing-training-web-workout";
const app = "https://training.invalid/api/garmin/workouts/qualified-summary";
const token = "fixture-owner-token";
const start = range - 4000;
const summaryPayload = () => Buffer.from(JSON.stringify({
  version: 1, type: "outdoor-running",
  workoutRef: createHash("sha256").update("training-web-private-workout-v1\0" + activity).digest("hex"),
  startUtc: new Date(start).toISOString(), elapsedSeconds: 1800, timerSeconds: 1734, recordedDistanceM: 5103,
}));
const keys = generateKeyPairSync("ed25519");
const signApproval = (record: QualifiedWorkoutDisplayApproval) => ({ record,
  signature: sign(null, qualifiedWorkoutDisplayApprovalBytes(record), keys.privateKey),
});
const request = (q = "?workoutId=" + signedRef, bearer = token, method = "GET") =>
  new Request(app + q, { method, headers: bearer ? { authorization: "Bearer " + bearer } : {} });

function fixture() {
  let now = range + 2000;
  let payload = summaryPayload();
  const record: QualifiedWorkoutDisplayApproval = { workoutRef: signedRef,
    pin: { owner: ownerUid, account: "synthetic-account", workout: activity,
      command: "00000001-0000-4000-a000-000000000001", dispatch: "00000002-0000-4000-a000-000000000002",
      cutoff: range, acquisition: { authorityDigest: "f".repeat(64), steps: ["associated", "detail", "fit", "token"] } },
    startMs: start, fields: ["recordedDistanceM", "elapsedSeconds"],
    generation: { key: "private-import/" + "e".repeat(64), generation: "134",
      digest: createHash("sha256").update(payload).digest("hex"), created: { seconds: range / 1000 - 1, nanoseconds: 0 } },
    notBefore: range + 1000, observeUntil: range + 60_000,
  };
  const mockIdToken = vi.fn<(token: string) => void>();
  let owner = ownerUid;
  const verifyOwner: typeof verifyHubOwner = async req => {
    // Keep the actual Firebase Bearer parsing/verification boundary; the verifier and admission email stay synthetic.
    const result = await verifyHubOwner(req, async () => ({
      verifyIdToken: async t => {
        mockIdToken(t);
        if (t !== token && t !== "fixture-other-uid") throw Error("bad");
        return { uid: owner, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true };
      },
    }));
    return result;
  };
  const readApproval = vi.fn(async () => signApproval(record) as ReturnType<typeof signApproval> | undefined);
  const readVisible = vi.fn(async () => ({ status: "published" as ImportStatus, generation: record.generation }));
  const readExact = vi.fn(async () => payload);
  const ports = { anchor: keys.publicKey, readApproval, readVisible, readExact, project: createQualifiedPrivateWorkoutSummary };
  const GET = createQualifiedWorkoutSummaryGET({ verifyOwner, now: () => now, ports });
  return { GET, readApproval, readVisible, readExact, record, mockIdToken, verifyOwner, ports, now: () => now,
    setNow(t: number) { now = t; }, setPayload(p: Buffer) { payload = p; }, setOwner(uid: string) { owner = uid; } };
}

async function expectNone(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
  expect(response.headers.get("vary")).toBe("Authorization");
  expect(await response.json()).toEqual({ summary: null });
}

describe("private qualified workout display route", () => {
  it("actual default route stays dynamic and closed to unauthenticated requests", async () => {
    expect(dynamic).toBe("force-dynamic");
    await expectNone(await GET(request(undefined, "")), 401);
  });

  it("uses actual auth parsing and exact read witness but emits only the signed metric subset", async () => {
    const f = fixture();
    const response = await f.GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(response.headers.get("vary")).toBe("Authorization");
    expect(await response.json()).toEqual({ summary: {
      source: "Garmin", sport: "outdoor-running", recordedDistanceM: 5103, elapsedSeconds: 1800,
    } });
    expect(f.readApproval).toHaveBeenCalledTimes(2);
    expect(f.readVisible).toHaveBeenCalledTimes(2);
    expect(f.readVisible.mock.calls[0]).toEqual([{
      pin: f.record.pin, startMs: start,
    }, expect.any(AbortSignal)]);
    expect(f.readExact.mock.calls[0]).toEqual([f.record.generation, 512, expect.any(AbortSignal)]);
  });

  it("denies wrong owner, bad tokens, write methods, arbitrary and provider-identifier selectors", async () => {
    const f = fixture();
    f.setOwner("somebody-else");
    await expectNone(await f.GET(request(undefined, "fixture-other-uid")), 404);
    await expectNone(await f.GET(request(undefined, "nonsense")), 401);
    f.setOwner(ownerUid);
    await expectNone(await f.GET(request(undefined, token, "POST")), 405);
    await expectNone(await f.GET(request("?workoutId=" + activity)), 404);
    await expectNone(await f.GET(request("?activityId=" + activity)), 400);
    await expectNone(await f.GET(request("?workoutId=arbitrary&workoutId=" + signedRef)), 400);
    await expectNone(await f.GET(request("?workoutId=" + signedRef + "&owner=" + ownerUid)), 400);
    expect(f.readVisible).not.toHaveBeenCalled();
    expect(f.readExact).not.toHaveBeenCalled();
  });

  it("denies missing, malformed or untrusted signed scope, or expired observation before touching storage", async () => {
    const f = fixture();
    f.readApproval.mockResolvedValueOnce(undefined);
    await expectNone(await f.GET(request()), 404);
    const good = signApproval(f.record);
    f.readApproval.mockResolvedValueOnce({ ...good, signature: Buffer.alloc(64) });
    await expectNone(await f.GET(request()), 404);
    f.readApproval.mockResolvedValueOnce(signApproval({ ...f.record, fields: ["timerSeconds", "timerSeconds"] }));
    await expectNone(await f.GET(request()), 404);
    f.readApproval.mockResolvedValueOnce({ ...good, record: { ...f.record, pin: { ...f.record.pin, workout: "10" } } });
    await expectNone(await f.GET(request()), 404);
    f.setNow(f.record.observeUntil);
    await expectNone(await f.GET(request()), 404);
    expect(f.readVisible).not.toHaveBeenCalled();
  });

  it("never opens pending, missing, quarantined, late or differing generation bytes", async () => {
    const f = fixture();
    for (const status of ["pending", "missing", "quarantined", "quarantine-observed"] as const) {
      f.readVisible.mockResolvedValueOnce({ status, generation: f.record.generation });
      await expectNone(await f.GET(request()), 404);
    }
    f.readVisible.mockResolvedValueOnce({ status: "published", generation: { ...f.record.generation, generation: "111" } });
    await expectNone(await f.GET(request()), 404);
    const late = { ...f.record.generation, created: { seconds: range / 1000, nanoseconds: 0 } };
    f.readApproval.mockResolvedValueOnce(signApproval({ ...f.record, generation: late }));
    f.readVisible.mockResolvedValueOnce({ status: "published", generation: late });
    await expectNone(await f.GET(request()), 404);
    expect(f.readExact).not.toHaveBeenCalled();
  });

  it("rejects approved metadata if the immutable bytes encode a different workout or exact start", async () => {
    const f = fixture();
    const wrongActivity = { ...f.record, pin: { ...f.record.pin, workout: "9911" } };
    f.readApproval.mockResolvedValueOnce(signApproval(wrongActivity));
    await expectNone(await f.GET(request()), 404);
    f.readApproval.mockResolvedValueOnce(signApproval({ ...f.record, startMs: start - 1 }));
    await expectNone(await f.GET(request()), 404);
    expect(f.readExact).toHaveBeenCalledTimes(2);
  });

  it("the app boundary denies projection bypass or leaked unapproved fields", async () => {
    const f = fixture();
    for (const project of [
      () => async () => ({ source: "Garmin", sport: "outdoor-running", recordedDistanceM: 5103, elapsedSeconds: 1800 } as const),
      (ports: Parameters<typeof createQualifiedPrivateWorkoutSummary>[0]) => async (input: Parameters<ReturnType<typeof createQualifiedPrivateWorkoutSummary>>[0]) => ({
        ...await createQualifiedPrivateWorkoutSummary(ports)(input),
        source: "Garmin", sport: "outdoor-running", timerSeconds: 1734,
      } as const),
    ]) {
      const get = createQualifiedWorkoutSummaryGET({ verifyOwner: f.verifyOwner, now: f.now, ports: { ...f.ports, project } });
      await expectNone(await get(request()), 404);
    }
  });

  it("copies only strict data properties before final reads; projector mutation does not escape", async () => {
    const f = fixture();
    let emitted: Record<string, unknown> | undefined;
    const project: typeof createQualifiedPrivateWorkoutSummary = ports => async input => {
      const actual = await createQualifiedPrivateWorkoutSummary(ports)(input);
      emitted = { ...actual };
      return emitted as NonNullable<typeof actual>;
    };
    f.readApproval.mockResolvedValueOnce(signApproval(f.record)).mockImplementationOnce(async () => {
      emitted!.elapsedSeconds = 99;
      emitted!.ownerUid = "local-sensitive-sentinel";
      Object.defineProperty(emitted!, "toJSON", { value: () => ({ leak: "local-sensitive-sentinel" }) });
      return signApproval(f.record);
    });
    const get = createQualifiedWorkoutSummaryGET({ verifyOwner: f.verifyOwner, now: f.now, ports: { ...f.ports, project } });
    const response = await get(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ summary: { source: "Garmin", sport: "outdoor-running",
      recordedDistanceM: 5103, elapsedSeconds: 1800 } });
  });

  it("rejects inherited or hidden toJSON and any accessor without running it", async () => {
    const f = fixture();
    const spy = vi.fn(() => ({ leak: "local-sensitive-sentinel" }));
    for (const mutate of [
      (o: object) => Object.setPrototypeOf(o, { toJSON: spy }),
      (o: object) => Object.defineProperty(o, "toJSON", { value: spy }),
      (o: object) => Object.defineProperty(o, "elapsedSeconds", { enumerable: true, get: spy }),
    ]) {
      const project: typeof createQualifiedPrivateWorkoutSummary = ports => async input => {
        const result = { ...await createQualifiedPrivateWorkoutSummary(ports)(input) };
        return mutate(result) as QualifiedWorkoutSummary;
      };
      const get = createQualifiedWorkoutSummaryGET({ verifyOwner: f.verifyOwner, now: f.now, ports: { ...f.ports, project } });
      await expectNone(await get(request()), 404);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("rejects a chosen selection that differs from the frozen signed pin before touching storage", async () => {
    const f = fixture();
    const project: typeof createQualifiedPrivateWorkoutSummary = ports => async input => {
      const wrong = { ...input.selection, pin: { ...input.selection.pin, account: "another-account" } };
      return createQualifiedPrivateWorkoutSummary(ports)({ ...input, selection: wrong,
        qualification: { ...input.qualification!, account: wrong.pin.account } });
    };
    const get = createQualifiedWorkoutSummaryGET({ verifyOwner: f.verifyOwner, now: f.now, ports: { ...f.ports, project } });
    await expectNone(await get(request()), 404);
    expect(f.readVisible).not.toHaveBeenCalled();
    expect(f.readExact).not.toHaveBeenCalled();
  });

  it("bounds a noncooperative projector by the caller signal", async () => {
    const f = fixture();
    const abort = new AbortController();
    const project: typeof createQualifiedPrivateWorkoutSummary = () => () => {
      abort.abort();
      return new Promise(() => {});
    };
    const get = createQualifiedWorkoutSummaryGET({ verifyOwner: f.verifyOwner, now: f.now, ports: { ...f.ports, project } });
    await expectNone(await get(new Request(app + "?workoutId=" + signedRef, {
      headers: { authorization: "Bearer " + token }, signal: abort.signal,
    })), 404);
    expect(f.readVisible).not.toHaveBeenCalled();
    expect(f.readExact).not.toHaveBeenCalled();
  });

  it("discards tampered bytes and a lost visibility/approval during the in-flight read; never falls back", async () => {
    const f = fixture();
    expect((await f.GET(request())).status).toBe(200);
    f.setPayload(Buffer.from("{}"));
    await expectNone(await f.GET(request()), 404);
    f.setPayload(summaryPayload());
    f.readVisible.mockResolvedValueOnce({ status: "published", generation: f.record.generation });
    f.readVisible.mockResolvedValueOnce({ status: "quarantined", generation: f.record.generation });
    await expectNone(await f.GET(request()), 404);
    f.readApproval.mockResolvedValueOnce(signApproval(f.record)).mockResolvedValueOnce(undefined);
    await expectNone(await f.GET(request()), 404);
    f.readExact.mockImplementationOnce(async () => { f.setNow(f.record.observeUntil); return summaryPayload(); });
    await expectNone(await f.GET(request()), 404);
  });
});
