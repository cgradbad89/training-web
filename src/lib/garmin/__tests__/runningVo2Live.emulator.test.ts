// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { Firestore } from "@google-cloud/firestore";
import { expect, it, vi } from "vitest";
import { ownerEmulator } from "./ownerEmulator";
import { inventedPermit, sourceFixture, syntheticDigest } from "./runningVo2SourceFixture";
import { fixtureAccess, fixtureResponse } from "./runningVo2ActivationFixture";
import * as gate from "../runningVo2Gate";
import * as proof from "../runningVo2Proof.server";
import { shiftCalendarDate } from "../dailyHealthSync";
import { initialRunningSeal, liveJournal } from "../runningVo2Live.server";
import { liveScope, runningWitness, type RunningLive, type Seal } from "../runningVo2Authority.server";
import { withdrawRunning } from "../runningVo2Reader.server";
import { bindRunningWeb } from "../runningVo2Registration.server";
import * as registration from "../runningVo2Registration.server";
import { GET } from "@/app/api/garmin/running-vo2/route";

const phase = process.env.RUNNING_LIVE_PHASE;
const enabled = process.env.D18_EMULATOR === "isolated" && (phase === "seed" || phase === "restart");
it.skipIf(!enabled)("keeps one qualification separate from permanent history, authority and withdrawal", async () => {
  const { db, rpc, project, host } = await ownerEmulator();
  const other = new Firestore({ projectId: project, databaseId: "r1-fixture", host, ssl: false, preferRest: false });
  try {
    const first = "2026-11-30", access = { ...fixtureAccess(first), projectId: project, accountDigest: syntheticDigest };
    const date = (i: number) => shiftCalendarDate(first, i);
    let index = 0;
    const now = () => Date.parse(date(index) + "T16:00:00Z");
    vi.spyOn(proof, "runningStoreTime").mockImplementation(now);
    vi.spyOn(gate, "runningVo2ScheduleEnabled").mockReturnValue(true);
    vi.spyOn(gate, "runningVo2ReadEnabled").mockReturnValue(true);
    vi.spyOn(gate, "runningVo2WithdrawalEnabled").mockReturnValue(true);
    const review = vi.fn();
    const witness = runningWitness(other, project, "r1-fixture");
    let accepted: string | null = null;
    function lane(role: RunningLive["role"]): RunningLive {
      const live: RunningLive = { witness, role, now, qualificationDate: first, review,
        permit: () => inventedPermit(scope, live, role === "qualification" ? null : accepted) };
      return live;
    }
    const qualification = lane("qualification");
    const scope = liveScope(db, access, qualification);
    const pin = other.doc("runningWitness/" + scope);
    const row = (calendarDate: string, v: object) => fixtureResponse([
      { sport: "RUNNING", generic: { calendarDate, ...v, unit: "mL/kg/min" } },
    ]);
    const firstPull = sourceFixture(db, access, now, async () => row(first, { vo2MaxValue: 55 }), { live: qualification });
    const root = db.doc(firstPull.base + "running-vo2");
    const grant = db.doc(root.path + "-proof");
    const signal = new AbortController().signal;
    const scheduled = sourceFixture(db, access, now, async () => {
      if (index === 3) return row(date(1), { vo2MaxValue: 44 });
      if (index === 30) return row(date(28), { vo2MaxPreciseValue: 46.72, vo2MaxValue: 47 });
      return fixtureResponse(undefined, 204);
    }, { live: lane("daily") });
    if (phase === "seed") {
      const seal = initialRunningSeal(scope, 1);
      await pin.create(seal);
      await grant.create({ schema: "running-proof/v2", seal, qualification: true, daily: false, read: false, withdraw: false });
      await Promise.all([firstPull.run("scheduled", signal), firstPull.run("scheduled", signal)]);
      expect(firstPull.tally.urls).toEqual(["/metrics-service/metrics/maxmet/daily/" + first + "/" + first + "?sport=RUNNING"]);
      expect(firstPull.tally.logins).toBe(1);
      expect(review).toHaveBeenCalledOnce();
      accepted = review.mock.calls[0][0].receipt;
      expect((await root.collection("days").get()).empty).toBe(true);
      expect((await root.get()).get("tracks")).toEqual([]);
      // Simulate a separately approved grant. No production transition exists.
      await grant.update({ qualification: false, read: true, daily: true, withdraw: true });
      for (index = 1; index <= 30; index++) {
        expect((await scheduled.run("scheduled", signal)).status).toBe("nothing_new");
      }
      expect(scheduled.tally.urls).toHaveLength(30);
      expect(scheduled.tally.urls.at(-1)).toBe("/metrics-service/metrics/maxmet/daily/2026-12-28/2026-12-30?sport=RUNNING");
      expect(scheduled.tally.logins).toBe(30);
      expect(scheduled.tally.closes).toBe(30);
      expect(review).toHaveBeenCalledOnce();
    } else {
      // Authority must be recovered independently. Never copy from a restored head.
      const saved = JSON.parse(process.env.RUNNING_DEMO_SEAL!) as { seal: Seal; accepted: string };
      expect(saved.seal.scope).toBe(scope);
      accepted = saved.accepted;
      if (!(await pin.get()).exists) await pin.create(saved.seal);
      await witness.verify(saved.seal);
    }
    index = 30;
    const seal = await witness.prior(scope);
    expect(seal.revision).toBe(62);
    const manifest = (await root.get()).data()!;
    expect(manifest.charges).toHaveLength(30);
    const stored = await root.collection("days").get();
    expect(stored.size).toBe(30);
    const live = lane("read");
    const auth = vi.fn(async () => ({ uid: access.uid, email: access.email, email_verified: true }));
    const bound = bindRunningWeb({ access, db, live, current: () => true, verifyIdToken: auth })!;
    vi.spyOn(registration, "registeredRunningWeb").mockReturnValue(bound);
    const get = () => GET(new Request(bound.origin + "/api/garmin/running-vo2",
      { headers: { authorization: "Bearer fixture" } }));
    const response = await get();
    expect(response.status).toBe(200);
    expect(auth).toHaveBeenCalledWith("fixture", true);
    const body = await response.json();
    expect(body.revision).toBe(62);
    expect(body.events.filter((e: { status: string }) => e.status === "measured")
      .map((e: { value: number }) => e.value)).toEqual([44, 46.72]);
    expect(JSON.stringify(body)).not.toMatch(/authorization|credential|receipt|accountDigest|qualification/);
    const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
    console.log("Synthetic permanent proof", { phase, revision: seal.revision, response: size(body),
      ledger: size(manifest), pages: stored.docs.reduce((n, d) => n + size(d.data()), 0),
      proof: size((await grant.get()).data()), floor: size(seal) });
    if (phase === "restart") {
      await scheduled.run("scheduled", signal);
      expect(scheduled.tally.urls).toHaveLength(0);
      await pin.update({ digest: "a".repeat(64) });
      expect((await get()).status).toBe(503);
      await pin.set(seal);
      await grant.update({ read: false });
      expect((await get()).status).toBe(503);
      await grant.update({ read: true });
      const journal = liveJournal(db, access, live);
      await expect(journal.read("other")).rejects.toThrow();
      const store = { db, access, live: lane("withdraw"), current: () => true };
      const request = { uid: access.uid, generation: 1, expectedRevision: seal.revision, sourceDate: date(28) };
      const approval = async () => ({ ...request, email: access.email, emailVerified: true, expiresAt: Date.now() + 10000 });
      expect(await withdrawRunning(store, request, approval)).toBe("withdrawn");
      expect(await withdrawRunning(store, request, approval)).toBe("replay");
      const after = await journal.read(access.uid);
      expect(after.history.events.some(e => e.sourceDate === date(28))).toBe(false);
      expect(after.history.events.some(e => e.status === "measured" && e.value === 44)).toBe(true);
      expect(after.revision).toBe(63);
      expect((await root.collection("days").get()).size).toBe(30);
      // Even a coordinated private head + proof restore cannot reopen an old generation.
      await root.set(manifest);
      await grant.update({ seal });
      expect((await get()).status).toBe(503);
    }
  } finally {
    vi.restoreAllMocks();
    await rpc.close();
    await Promise.all([db.terminate(), other.terminate()]);
  }
});
