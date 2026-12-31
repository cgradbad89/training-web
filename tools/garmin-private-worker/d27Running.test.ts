// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mockFirestore } from "@/lib/garmin/__tests__/mockFirestore";
import { sourceFixture, syntheticDigest } from "@/lib/garmin/__tests__/runningVo2SourceFixture";
import { fixtureAccess, fixtureProof, fixtureResponse } from "@/lib/garmin/__tests__/runningVo2ActivationFixture";
import * as proof from "@/lib/garmin/runningVo2Proof.server";
import * as gate from "@/lib/garmin/runningVo2Gate";
import { runningJournal } from "@/lib/garmin/runningVo2Journal.server";
import { dailyHealthPort } from "@/lib/garmin/dailyHealthProvider.server";
import { runningContinuation } from "./d27Running.mts";

const date = "2026-12-29";
const at = Date.parse(date + "T14:07:00Z");
const value = [{ sport: "RUNNING", generic: { calendarDate: date, vo2MaxPreciseValue: 46.72, vo2MaxValue: 47 } }];
const signal = new AbortController().signal;
const log = vi.fn();
const enable = () => vi.spyOn(gate, "runningVo2ScheduleEnabled").mockReturnValue(true);

function setup(options: Parameters<typeof sourceFixture>[4] = {}) {
  const now = { at };
  const { firestore: db, rows, beforeCommit } = mockFirestore();
  const access = { ...fixtureAccess(date), accountDigest: syntheticDigest };
  Object.assign(db, { projectId: access.projectId, databaseId: access.databaseId });
  const send = vi.fn(async () => fixtureResponse(value));
  const h = sourceFixture(db, access, () => now.at, send, options);
  const root = h.base + "running-vo2", permit = root + "-proof";
  const grant = fixtureProof(db, access);
  rows.set(permit, grant);
  const page = () => rows.get(root + "/days/" + date);
  const clock = vi.spyOn(proof, "runningStoreTime").mockImplementation(() => now.at);
  return { ...h, db, access, rows, root, permit, grant, send, page, now, clock, beforeCommit };
}
beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(log); });
afterEach(() => {
  const logged = JSON.stringify(log.mock.calls);
  vi.restoreAllMocks();
  vi.useRealTimers();
  log.mockClear();
  expect(logged).not.toMatch(/Bearer|ApiKey|invented|garmin_guid|46\.72|accessToken|connectapi|fixture|private body/);
});

it("only reaches the injected TLS primitive after a single eligible settled health session", async () => {
  enable();
  const h = setup();
  h.send.mockImplementationOnce(async () => {
    expect(h.rows.get(h.base + "control")).toMatchObject({ active: null });
    expect(h.rows.get(h.base + "daily")).toMatchObject({ healthDone: true, workoutsDone: true });
    expect(h.rows.get(h.permit)).toMatchObject({ revision: 1 });
    return fixtureResponse(value);
  });
  await Promise.all([h.run("scheduled", signal), h.run("scheduled", signal)]);
  expect(h.tally).toMatchObject({ logins: 1, summaries: 1, sleep: 1, secure: true, published: 1,
    urls: ["/metrics-service/metrics/maxmet/daily/" + date + "/" + date + "?sport=RUNNING"] });
  expect(h.page()).toMatchObject({ outcome: { code: "received", results: [
    { sourceDate: date, result: { status: "measured", precision: "precise", value: 46.72 } }] } });
  expect(h.rows.get(h.permit)).toMatchObject({ revision: 2 });
  expect(h.lastSignal()?.aborted).toBe(true);
});

it.each(["disabled", "absent", "manual", "account", "credential", "owner", "failed", "expired",
  "clock", "missing-proof", "tampered", "revoked", "generation", "changed-after-reserve"])(
  "keeps the optional exchange closed for %s", async reason => {
    if (reason !== "disabled") enable();
    const h = setup({ noRunning: reason === "absent", account: reason === "account" ? "other" : undefined,
      uid: reason === "owner" ? "different" : undefined, failPublication: reason === "failed",
      policyRevision: reason === "credential" ? "two" : undefined });
    if (reason === "expired") h.now.at += 30 * 86400000;
    if (reason === "clock") h.clock.mockReturnValue(at - 1);
    if (reason === "missing-proof") h.rows.delete(h.permit);
    if (reason === "tampered") h.grant.digest = "0".repeat(64);
    if (reason === "revoked") h.grant.schedule = false;
    if (reason === "generation") h.grant.generation++;
    if (reason === "changed-after-reserve") h.beforeCommit(h.root, () => { h.access.generation++; });
    await h.run(reason === "manual" ? "manual" : "scheduled", signal);
    expect(h.tally.urls).toHaveLength(0);
    expect(h.page()).toBeUndefined();
    if (!["account", "failed"].includes(reason)) expect(h.tally.published).toBeGreaterThan(0);
    if (reason === "changed-after-reserve") expect(h.rows.get(h.permit)).toMatchObject({ revision: 1 });
  });

it.each([
  [204, undefined, "empty"], [200, [], "received"], [200, { extra: true }, "malformed"],
  [302, undefined, "failed"], [401, undefined, "denied"], [403, undefined, "denied"],
  [429, undefined, "quota"], [500, undefined, "failed"], [200, "a".repeat(65536), "oversize"],
] as const)("meters a single response %# with no extra login or replay", async (status, body, code) => {
  enable();
  const h = setup();
  h.send.mockResolvedValue(fixtureResponse(body, status));
  expect((await h.run("scheduled", signal)).status).toBe("nothing_new");
  await h.run("scheduled", signal);
  expect(h.page()).toMatchObject({ outcome: { code } });
  expect(h.tally.logins).toBe(1);
  expect(h.tally.urls).toHaveLength(1);
  if (status === 429 || status === 401 || status === 403) {
    h.now.at += 86400000;
    await h.run("scheduled", signal);
    expect(h.tally.urls).toHaveLength(1);
  }
});

it.each([{ mime: "text/html" }, { encoding: "gzip" }])("rejects incompatible metadata %#", async options => {
  enable();
  const h = setup(options);
  await h.run("scheduled", signal);
  expect(h.page()).toMatchObject({ outcome: { code: "failed" } });
  expect(JSON.stringify(h.page())).not.toContain("46.72");
});

it("aborts an unresponsive exchange at five seconds with no retry", async () => {
  enable();
  vi.useFakeTimers();
  const h = setup();
  h.send.mockImplementation(() => new Promise(() => {}));
  const run = h.run("scheduled", signal);
  await vi.advanceTimersByTimeAsync(5000);
  await run;
  expect(h.lastSignal()?.aborted).toBe(true);
  expect(h.page()).toMatchObject({ outcome: { code: "timeout" } });
  expect(h.tally.urls).toHaveLength(1);
});

it("never publishes a late response after a generation change, even under the successor", async () => {
  enable();
  const h = setup();
  h.send.mockImplementationOnce(async () => {
    const current = h.rows.get(h.permit) as typeof h.grant;
    h.rows.set(h.permit, { ...current, generation: 2 });
    return fixtureResponse(value);
  });
  await h.run("scheduled", signal);
  expect(h.page()).toBeUndefined();
  const next = runningJournal(h.db, { ...h.access, generation: 2 });
  const { slots } = h.rows.get(h.root) as { slots: (Parameters<typeof next.publish>[0] & {receipt: null; halt: false})[] };
  const { date: day, at: booked, generation, binding, ranAt } = slots[0];
  await expect(next.publish({ date: day, at: booked, generation, binding, ranAt }, {
    code: "empty", observedAt: booked, results: [{ sourceDate: date, result: { status: "missing" } }],
  })).rejects.toThrow();
});

it("refuses a mismatched database and noncanonical URLs before opening a socket", async () => {
  enable();
  const h = setup();
  expect(() => runningJournal(h.db, { ...h.access, databaseId: "other" })).toThrow();
  expect(() => runningJournal(h.db, { ...h.access, projectId: "other" })).toThrow();
  const extra = runningContinuation(h.access.uid, { enabled: () => true, now: () => at, policy: h.access }, h.worker)!;
  const path = "/metrics-service/metrics/maxmet/daily/" + date + "/" + date + "?sport=RUNNING";
  for (const url of ["https://other.invalid" + path, "http://personal.connectapi.garmin.com" + path,
    "https://personal.connectapi.garmin.com" + path + "&sport=CYCLING"]) {
    await expect(extra.exchange({ url, redirect: "error", method: "GET", signal, accept: "application/json",
      authorization: "Bearer synthetic" })).rejects.toThrow();
  }
  expect(h.tally.urls).toHaveLength(0);
});

it("does not expose a borrowed session through the daily port while closed", () => {
  const h = setup();
  const credential = vi.fn(), sendOnce = vi.fn(), exchange = vi.fn();
  const port = dailyHealthPort({ enabled: () => true, now: () => at, policy: h.access },
    { credential, sendOnce }, { query: { endpoint: "runningVo2", startDate: date, endDate: date }, exchange });
  expect(port.running).toBeUndefined();
  expect(credential).not.toHaveBeenCalled();
  expect(sendOnce).not.toHaveBeenCalled();
  expect(exchange).not.toHaveBeenCalled();
});

it("rejects a second call even if the first one receives no response", async () => {
  enable();
  const h = setup();
  h.send.mockRejectedValueOnce(Error("private body"));
  const extra = runningContinuation(h.access.uid, { enabled: () => true, now: () => at, policy: h.access }, h.worker)!;
  const url = "https://personal.connectapi.garmin.com/metrics-service/metrics/maxmet/daily/" + date + "/" + date + "?sport=RUNNING";
  const invoke = () => extra.exchange({ url, redirect: "error", method: "GET", signal, accept: "application/json",
    authorization: "Bearer synthetic" });
  await expect(invoke()).rejects.toThrow("Running exchange unavailable");
  await expect(invoke()).rejects.toThrow();
  expect(h.send).toHaveBeenCalledOnce();
});

it("does not publish after revocation or retry the interrupted reservation", async () => {
  enable();
  const h = setup();
  h.send.mockImplementationOnce(async () => {
    const current = h.rows.get(h.permit) as typeof h.grant;
    h.rows.set(h.permit, { ...current, schedule: false });
    return fixtureResponse(value);
  });
  await h.run("scheduled", signal);
  expect(h.page()).toBeUndefined();
  h.now.at += 86400000;
  await h.run("scheduled", signal);
  expect(h.tally.urls).toHaveLength(1);
  expect(h.tally.published).toBe(2);
});
