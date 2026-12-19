// @vitest-environment node
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createRoutineManualRoute } from "@/app/api/garmin/workouts/manual/routeComposition";
import { discoverGarminActivities } from "../discovery";
import type { GarminActivityCandidate } from "../providerResponses";
import {
  firstRoutineManualLimits, nextRoutineCharges, type RoutineManualAdmissionStore, type RoutineManualAdmissionTx,
} from "../routineManualAdmission.server";
import { createRoutineManualComposition, type RoutineDispatchPin } from "../routineManualComposition.server";
import { claimRoutineDiscoverySelection } from "../routineDiscoverySelection.server";
import { activity, discoveryRequest, Fixture, initialTime, response, scope, tokenResponse } from "./fixtures";

const origin = "https://routine-discovery.invalid";
const executionTarget = "synthetic-worker";
const fromMs = initialTime - 86_400_000;
const throughMs = initialTime;
const activityId = "9223372036854775807";
const run = activity(activityId, "2040-01-02 06:58:00", "2040-01-02 11:58:00");
const olderRun = activity("9007199254740993", "2040-01-02 06:57:00", "2040-01-02 11:57:00");
type Transaction = Parameters<typeof claimRoutineDiscoverySelection>[1];
type Snapshot = Parameters<Parameters<Transaction>[2]>[0];
type Identity = ReturnType<Snapshot["identity"]>;

async function scenario(options: { rows?: string[]; stopAfterFirst?: "truncated" | "budget" } = {}) {
  const f = new Fixture();
  f.disposition = "held"; // The fixture records membership without queuing work.
  const sourceRows = options.rows ?? [run];
  f.withPages({ 0: sourceRows, [sourceRows.length]: [] });
  if (options.stopAfterFirst === "truncated") {
    const normal = f.transport;
    f.transport = async req => req.method === "POST" ? tokenResponse()
      : new URL(req.url).searchParams.get("start") === "0" ? normal(req) : response("[");
  }
  const rows = new Map<number, readonly GarminActivityCandidate[]>();
  const activityPage = f.client.activityPage.bind(f.client);
  vi.spyOn(f.client, "activityPage").mockImplementation(async (execution, query) => {
    const fetched = await activityPage(execution, query);
    rows.set(query.start, fetched);
    return fetched;
  });
  const pageCap = options.stopAfterFirst === "budget" ? 1 : 2;
  const discovery = await discoverGarminActivities(f.client, f.execution({ pages: pageCap, retries: 1 }),
    discoveryRequest, f.state, f.candidates);
  const job = [...f.jobs.values()][0];
  if (!job) throw Error("Missing synthetic discovery job");
  const pin = { ownerUid: scope.uid, accountLineage: "fixture-lineage", epoch: discoveryRequest.requestEpoch,
    requestBasis: job.requestBasis, fromMs, throughMs, pageCap, candidateCap: 4,
    provider: scope, policyVersion: f.policyVersion };
  const observed = [...f.pages.values()].map(receipt => ({
    receipt,
    rows: rows.get(receipt.cursor) ?? [],
    candidates: [...f.receipts.values()].filter(candidate => candidate.cursor === receipt.cursor),
  }));
  let time = initialTime;
  let spent = false;
  let lostAck = false;
  let used = 0;
  let handoffs = 0;
  const identities = new Map<string, Identity>([
    [activityId, "clear"], ["9007199254740993", "clear"],
  ]);
  const limits = { ...firstRoutineManualLimits, imports: 1, requests: firstRoutineManualLimits.requestsPerImport,
    bytes: firstRoutineManualLimits.bytesPerImport };
  const policy = { ownerUid: pin.ownerUid, accountLineage: pin.accountLineage, epoch: pin.epoch,
    opensAt: time - 1000, endsAt: time + 120_000, limits };
  const seals = new Map<string, string>();
  const signingKey = generateKeyPairSync("ed25519");
  const issueSignature = vi.fn((bytes: Buffer) => sign(null, bytes, signingKey.privateKey));
  const readIdentity = vi.fn(({ activityId }: GarminActivityCandidate) => identities.get(activityId) ?? "unknown");
  const transaction = (patch: Partial<Snapshot> = {}): Transaction => async (expected, cutoff, check) => {
    expect(expected).toEqual(pin);
    let staged = false;
    const outcome = check({ accountLineage: pin.accountLineage, fromMs, throughMs, job, pages: observed, spent,
      budgetAllowsSelection: !!nextRoutineCharges({
        imports: used, requests: used * limits.requestsPerImport, bytes: used * limits.bytesPerImport,
      }, used, limits),
      identity: readIdentity, ...patch,
      consume: () => { staged = true; },
    });
    if (staged) {
      if (spent || time >= cutoff) throw Error("Synthetic transaction precondition");
      spent = true;
      handoffs++;
      if (lostAck) throw Error("Synthetic handoff acknowledgment lost");
    }
    return outcome;
  };

  // Synthetic issuer at the existing verifier's boundary. Only a definitely
  // consumed receipt can supply the ID and start. The browser sees one opaque ref.
  async function issue(patch?: Partial<Snapshot>) {
    const selection = await claimRoutineDiscoverySelection(pin, transaction(patch), () => time);
    if (selection.state !== "candidate") return;
    const deadline = Math.min(time + 10_000, pin.throughMs + 60_001);
    if (deadline <= time) return;
    const ref = randomBytes(24).toString("base64url");
    const bytes = Buffer.from(JSON.stringify(["training-web/routine-manual-selection/v1", ref, pin.ownerUid,
      pin.accountLineage, pin.epoch, selection.candidate.id, selection.candidate.startMs, randomUUID(), randomUUID(),
      executionTarget, policy.opensAt, deadline, time]));
    const sig = issueSignature(bytes);
    seals.set(ref, bytes.toString("base64url") + "." + sig.toString("base64url"));
    return ref;
  }

  let admitted: Parameters<RoutineManualAdmissionTx["admit"]> | undefined;
  const store: RoutineManualAdmissionStore = {
    async transactionOnce(check) {
      let staged: typeof admitted;
      const result = check({
        epoch: key => admitted?.[0].epochKey === key ? admitted[1] : undefined,
        day: key => admitted?.[0].dayKey === key ? admitted[2] : undefined,
        slot: key => admitted?.[0].ownerKey === key ? { active: admitted[0].commandKey, fence: admitted[0].fence } : undefined,
        command: key => admitted?.[0].commandKey === key ? admitted[0] : undefined,
        claim: key => admitted?.[0].claimKey === key ? admitted[0] : undefined,
        admit: (...args) => { staged = args; },
      });
      if (staged) {
        admitted = staged;
        used++;
      }
      return result;
    },
    async readCurrent(ticket) { return ticket === admitted?.[0]; },
  };
  const worker = vi.fn<(pin: RoutineDispatchPin, signal: AbortSignal) => Promise<void>>(async () => {});
  const readSelection = vi.fn(async (ref: string) => seals.get(ref));
  const route = () => createRoutineManualRoute({
    origin, ...policy, epochOpensAt: policy.opensAt, epochEndsAt: policy.endsAt, now: () => time,
    executionTarget, authorityKey: signingKey.publicKey, resolveSelection: readSelection,
    owner: async () => ({ ok: true, uid: pin.ownerUid }),
    dispatch: createRoutineManualComposition({ policy, executionTarget, now: () => time, store,
      dispatchOnce: worker,
      verifyAcceptance: async () => undefined, // Discovery hands off work and never claims publication.
    }),
  });
  async function post(body: object) {
    const req = new Request(origin + "/api/garmin/workouts/manual", { method: "POST",
      headers: { origin, "content-type": "application/json", authorization: "Bearer synthetic-owner" }, body: JSON.stringify(body) });
    const res = await route()(req);
    return [res.status, await res.json()];
  }
  return { f, discovery, observed, identities, readIdentity, issue, issueSignature, worker, post, readSelection,
    handedOff: () => handoffs, ticket: () => admitted?.[0], now: (at: number) => { time = at; },
    exhaustBudget: () => { used = limits.imports; }, loseAck: () => { lostAck = true; } };
}

it("hands one receipt-complete server member to signed manual Sync and fences both kinds of replay", async () => {
  const s = await scenario({ rows: [run, olderRun] });
  s.identities.set("9007199254740993", "claimed");
  expect(s.discovery).toMatchObject({ coverage: "complete", progress: { cursor: 2, acknowledgedPages: 2 } });
  expect(await s.post({ activityId })).toEqual([400, { status: "selection-required" }]);
  expect(s.readSelection).not.toHaveBeenCalled();
  const ref = await s.issue();
  expect(ref).toMatch(/^[A-Za-z0-9_-]{32}$/);
  expect(s.readIdentity.mock.calls.map(([member]) => member.activityId)).toEqual([activityId, "9007199254740993"]);
  expect(await s.issue()).toBeUndefined();
  expect(s.issueSignature).toHaveBeenCalledTimes(1);
  expect(s.handedOff()).toBe(1);
  expect(await s.post({ selectionRef: ref })).toEqual([202, { status: "pending" }]);
  expect(s.ticket()).toMatchObject({ activityId, workoutStartMs: initialTime - 120_000,
    requestId: expect.any(String), dispatchId: expect.any(String) });
  expect(await s.post({ selectionRef: ref })).toEqual([409, { status: "review" }]);
  expect(s.worker).toHaveBeenCalledTimes(1);
  expect(s.worker.mock.calls[0][0].ticket).toBe(s.ticket());
  expect(s.f.offsets).toEqual(["0", "2"]);
});

it("keeps partial, stale, mismatched, ambiguous, capped and uncertain receipt evidence outside signed execution", async () => {
  for (const stopAfterFirst of ["truncated", "budget"] as const) {
    const s = await scenario({ stopAfterFirst });
    expect(s.discovery).toMatchObject({ coverage: "incomplete", reason: stopAfterFirst === "budget" ? "budget" : "response" });
    expect(await s.issue()).toBeUndefined();
    expect(s.readIdentity).not.toHaveBeenCalled();
    expect(s.f.offsets).toEqual(stopAfterFirst === "budget" ? ["0"] : ["0", "1"]);
    expect(s.issueSignature).not.toHaveBeenCalled();
    expect(s.worker).not.toHaveBeenCalled();
  }

  const s = await scenario({ rows: [run, olderRun] });
  const expectClosed = async (patch?: Partial<Snapshot>) => {
    expect(await s.issue(patch)).toBeUndefined();
    expect(s.issueSignature).not.toHaveBeenCalled();
    expect(await s.post({ selectionRef: "unknown_fixture_ref_for_deny_control" })).toEqual([409, { status: "review" }]);
    expect(s.worker).not.toHaveBeenCalled();
  };
  await expectClosed({ accountLineage: "unrelated-fixture" });
  await expectClosed({ pages: s.observed.slice(1) }); // Terminal receipt stripped of its membership page.
  const [first, terminal] = s.observed;
  await expectClosed({ pages: [{ ...first, receipt: { ...first.receipt, completeAt: throughMs - 1 } }, terminal] });
  await expectClosed({ pages: [{ ...first, rows: first.rows.slice(1) }, terminal] });
  await expectClosed({ pages: [{ ...first, rows: [{ ...first.rows[0], startTimeGMT: "2040-01-02 11:58:01" }, first.rows[1]] }, terminal] });
  expect(s.readIdentity).not.toHaveBeenCalled();
  await expectClosed(); // Two clear members.
  s.identities.set("9007199254740993", "possible-healthkit");
  await expectClosed(); // One clear member does not outweigh uncertain HealthKit overlap.
  s.identities.set("9007199254740993", "claimed");
  s.now(initialTime + 60_001);
  await expectClosed();
  s.now(initialTime);
  s.exhaustBudget();
  await expectClosed();
  expect(s.handedOff()).toBe(0);

  const uncertain = await scenario();
  uncertain.loseAck();
  expect(await uncertain.issue()).toBeUndefined();
  expect(await uncertain.issue()).toBeUndefined();
  expect(uncertain.handedOff()).toBe(1);
  expect(uncertain.issueSignature).not.toHaveBeenCalled();
  expect(uncertain.worker).not.toHaveBeenCalled();

  const expiring = await scenario();
  expiring.now(throughMs + 59_999);
  const ref = await expiring.issue();
  expect(ref).toMatch(/^[A-Za-z0-9_-]{32}$/);
  expiring.now(throughMs + 60_001);
  expect(await expiring.post({ selectionRef: ref })).toEqual([409, { status: "review" }]);
  expect(expiring.worker).not.toHaveBeenCalled();
});
