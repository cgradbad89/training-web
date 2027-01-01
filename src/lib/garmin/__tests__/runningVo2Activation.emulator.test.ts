// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { expect, it, vi } from "vitest";
import type { User } from "firebase/auth";
import { ownerEmulator } from "./ownerEmulator";
import * as registration from "../runningVo2Registration.server";
import * as proof from "../runningVo2Proof.server";
import { sourceFixture, syntheticDigest } from "./runningVo2SourceFixture";
import { fixtureAccess, fixtureProof, fixtureResponse } from "./runningVo2ActivationFixture";
import * as gate from "../runningVo2Gate";
import * as readers from "../runningVo2Reader.server";
import { runningJournal } from "../runningVo2Journal.server";
import { selectRunningVo2 } from "../runningVo2";
import { routineEasternDay } from "../routineManualAdmission.server";
import { shiftCalendarDate } from "../dailyHealthSync";
import { GET } from "@/app/api/garmin/running-vo2/route";
import { readRunningFeed } from "@/services/garminRunningVo2";

const phase = process.env.RUNNING_EMULATOR_PHASE;
const isolated = process.env.D18_EMULATOR === "isolated" && (phase === "seed" || phase === "restart");

it.skipIf(!isolated)("uses durable private reservations and fresh client reads across independent processes", async () => {
  const { db, rpc, project } = await ownerEmulator();
  try {
    const pilotEnd = shiftCalendarDate(routineEasternDay(Date.now()), -1);
    const first = shiftCalendarDate(pilotEnd, -29);
    const date = (i: number) => shiftCalendarDate(first, i);
    const access = { ...fixtureAccess(first), projectId: project, accountDigest: syntheticDigest,
      minimumRevision: phase === "restart" ? 60 : 0 };
    const uid = access.uid;
    const apple = db.doc("users/" + uid + "/healthMetrics/" + date(27));
    const ordinary = db.doc("users/" + uid + "/garminDailyHealth/" + date(27));
    const write = vi.spyOn(gate, "runningVo2ScheduleEnabled").mockReturnValue(true);
    const open = vi.spyOn(gate, "runningVo2ReadEnabled").mockReturnValue(true);
    const at = (i: number) => Date.parse(date(i) + "T16:00:00Z");
    let index = 0;
    const sendOnce = vi.fn(async () => {
      if (index === 2) return fixtureResponse([{ sport: "RUNNING", generic: { calendarDate: date(0), vo2MaxValue: 44 } }]);
      if (index === 29) return fixtureResponse([{ sport: "RUNNING", generic: {
        calendarDate: date(27), vo2MaxPreciseValue: 46.72, vo2MaxValue: 47 } }]);
      return fixtureResponse(undefined, 204);
    });
    vi.spyOn(proof, "runningStoreTime").mockImplementation(() => at(index));
    const { run, base, tally } = sourceFixture(db, access, () => at(index), sendOnce);
    const permit = db.doc(base + "running-vo2-proof");
    const head = db.doc(base + "running-vo2");
    const receipt = db.doc(head.path + "/days/" + date(29));
    const journal = runningJournal(db, access);
    if (phase === "seed") {
      await permit.create(fixtureProof(db, access));
      await apple.create({ vo2_max: 41.3 });
      await ordinary.create({ steps: 3500 });
      const before = await db.getAll(apple, ordinary);
      const signal = new AbortController().signal;
      await Promise.all([run("scheduled", signal), run("scheduled", signal)]);
      expect(sendOnce).toHaveBeenCalledOnce();
      for (index = 1; index < 30; index++) {
        expect((await run("scheduled", signal)).status).toBe("nothing_new");
      }
      expect(sendOnce).toHaveBeenCalledTimes(30);
      expect(tally).toMatchObject({ secure: true, logins: 30, summaries: 30, sleep: 30, published: 30 });
      expect(tally.urls).toHaveLength(30);
      console.log("Injected scheduled calls", { ...tally, urls: tally.urls.length });
      expect(tally.urls[29]).toBe("/metrics-service/metrics/maxmet/daily/" + date(27) + "/" + date(29) + "?sport=RUNNING");
      const after = await db.getAll(apple, ordinary);
      expect(after.every((s, i) => s.updateTime!.isEqual(before[i].updateTime!))).toBe(true);
    }
    index = 29;
    const manifest = (await head.get()).data()!;
    expect(manifest.revision).toBe(60);
    expect(manifest.slots).toHaveLength(30);
    const grant = (await permit.get()).data()!;
    expect(grant.revision).toBe(60);
    await expect(runningJournal(db, { ...access, minimumRevision: 61 }).read(uid)).rejects.toThrow();
    await expect(runningJournal(db, { ...access, generation: 2 }).read(uid)).rejects.toThrow();
    const latest = await receipt.get();
    const { booking, outcome } = latest.data()!;
    const stamp = latest.get("publishedAt");
    const known = stamp.seconds * 1000 + Math.ceil(stamp.nanoseconds / 1e6);
    expect(await journal.publish(booking, outcome)).toBe("replay");
    await expect(journal.publish(booking, { ...outcome, observedAt: outcome.observedAt + 1 })).rejects.toThrow();
    await expect(journal.read("other")).rejects.toThrow();
    await expect(runningJournal(db, { ...access, accountDigest: "c".repeat(64) }).read(uid)).rejects.toThrow();
    const origin = "https://app.invalid";
    const verifyIdToken = vi.fn(async () => ({ uid, email: access.email, email_verified: true }));
    let current = true;
    const source = { db, access, auth: async () => ({ verifyIdToken }), origin, current: () => current };
    vi.spyOn(registration, "registeredRunningWeb").mockReturnValue(source);
    const http = vi.fn((p: string, init: RequestInit) => GET(new Request(origin + p, init)));
    vi.stubGlobal("fetch", http);
    const user = { uid, email: access.email, emailVerified: true, getIdToken: async () => "invented" } as User;
    const read = () => readRunningFeed(user, 1, new AbortController().signal);
    const result = await read();
    if (result.state !== "ready") throw Error("Expected an emulator history");
    expect(http).toHaveBeenCalledOnce();
    const readings = result.history.events.filter(r => r.status === "measured");
    expect(readings.map(r => [r.sourceDate, r.value, r.precision])).toEqual([[date(0), 44, "rounded"], [date(27), 46.72, "precise"]]);
    expect(readings[1].availableAt).toBe(known);
    expect(readings[1].observedAt).toBe(at(29));
    expect(known).toBeGreaterThan(at(29));
    const select = (now: number) => selectRunningVo2(result.history, uid, routineEasternDay(now), new Date(now), null)!;
    expect(select(known - 1).readings[0].value).toBe(44);
    expect(select(known).readings[0].value).toBe(46.72);
    expect(JSON.stringify(result)).not.toMatch(/accountDigest|receipt|privateRoutine|apiKey|binding|rawBody|ledger/);
    const docs = (await head.collection("days").get()).docs;
    expect(docs).toHaveLength(30);
    const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
    console.log("Synthetic history", { phase, proof: bytes(grant), head: bytes(manifest), pages: docs.reduce((n, d) => n + bytes(d.data()), 0),
      largest: Math.max(...docs.map(d => bytes(d.data()))), wire: bytes({ revision: 60, events: result.history.events }),
      observations: readings.length, dates: result.history.events.length, known });
    if (phase === "restart") {
      await run("scheduled", new AbortController().signal);
      expect(sendOnce).not.toHaveBeenCalled();
      write.mockReturnValue(false);
      open.mockReturnValue(false);
      expect((await read()).state).toBe("unsupported");
      expect(http).toHaveBeenCalledOnce();
      open.mockReturnValue(true);
      expect(await read()).toEqual(result);
      expect((await head.get()).data()).toEqual(manifest);
      current = false;
      await expect(read()).rejects.toThrow();
      current = true;
      await permit.update({ read: false });
      await expect(read()).rejects.toThrow();
      await permit.update({ read: true });
      expect(await read()).toEqual(result);
      const target = { uid, generation: 1, sourceDate: date(27), expectedRevision: 60 };
      const approval = { ...target, email: access.email, emailVerified: true, expiresAt: Date.now() + 60000 };
      const withdraw = (request = target, grant = approval) => readers.withdrawRunning(source, request, async () => grant);
      await expect(withdraw()).rejects.toThrow();
      vi.spyOn(gate, "runningVo2WithdrawalEnabled").mockReturnValue(true);
      for (const extra of [{ uid: "other" }, { sourceDate: date(26) }, { generation: 2 }, { expiresAt: 1 },
        { emailVerified: false }, { expectedRevision: 59 }]) {
        await expect(withdraw(target, { ...approval, ...extra })).rejects.toThrow();
      }
      await expect(withdraw({ ...target, expectedRevision: 59 }, { ...approval, expectedRevision: 59 })).rejects.toThrow();
      await permit.update({ withdraw: false });
      await expect(withdraw()).rejects.toThrow();
      await permit.update({ withdraw: true });
      expect(await withdraw()).toBe("withdrawn");
      expect(await withdraw()).toBe("replay");
      const redacted = await read();
      expect(redacted.state).toBe("ready");
      const retained = (await permit.get()).data()!;
      expect(retained.revision).toBe(61);
      await permit.set(grant);
      await expect(read()).rejects.toThrow();
      await permit.set({ ...retained, generation: 2 });
      await expect(read()).rejects.toThrow();
      await permit.set(retained);
      expect(await read()).toEqual(redacted);
      expect(JSON.stringify(redacted)).not.toContain("46.72");
      expect((await receipt.get()).data()).toEqual(latest.data());
      expect((await apple.get()).data()).toEqual({ vo2_max: 41.3 });
      expect((await ordinary.get()).data()).toEqual({ steps: 3500 });
    }
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rpc.close();
    await db.terminate();
  }
}, 65000);
