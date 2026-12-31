// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { canBookRunning, initialRunningSeal, liveJournal } from "../runningVo2Live.server";
import { livePermit, liveScope, runningWitness, type RunningLive, type RunningPermit } from "../runningVo2Authority.server";
import { mockFirestore } from "./mockFirestore";
import { fixtureAccess, fixtureResponse } from "./runningVo2ActivationFixture";
import { inventedPermit, sourceFixture, syntheticDigest } from "./runningVo2SourceFixture";
import { shiftCalendarDate } from "../dailyHealthSync";
import { registeredRunningWorker } from "../../../../tools/garmin-private-worker/d27Running.mts";
import { registeredRunningWeb } from "../runningVo2Registration.server";
import * as proof from "../runningVo2Proof.server";
import * as gate from "../runningVo2Gate";

const first = "2028-03-01";
const date = (n: number) => shiftCalendarDate(first, n);
const at = (n: number) => Date.parse(date(n) + "T16:00:00Z");
const row = { sport: "RUNNING", generic: { calendarDate: date(-1), vo2MaxValue: 45, unit: "mL/kg/min" } };
const start = () => vi.spyOn(gate, "runningVo2ScheduleEnabled").mockReturnValue(true);
const signal = new AbortController().signal;
function fixture(response = fixtureResponse([row]), patch: Partial<RunningPermit> = {}) {
  const main = mockFirestore(), floor = mockFirestore();
  const access = { ...fixtureAccess(first), accountDigest: syntheticDigest };
  const db = Object.assign(main.firestore, { projectId: access.projectId, databaseId: access.databaseId });
  Object.assign(floor.firestore, { projectId: access.projectId, databaseId: "independent" });
  let i = 0;
  const now = () => at(i);
  vi.spyOn(proof, "runningStoreTime").mockImplementation(now);
  const review = vi.fn();
  const live: RunningLive = { role: "qualification", qualificationDate: date(-1), now, review,
    witness: runningWitness(floor.firestore as Parameters<typeof runningWitness>[0], access.projectId, "independent"),
    permit: () => ({ ...inventedPermit(scope, live, null), ...patch }) };
  const scope = liveScope(db, access, live);
  const seat = sourceFixture(db, access, now, async () => response, { live });
  const root = seat.base + "running-vo2";
  const seal = initialRunningSeal(scope, 1);
  const key = "runningWitness/" + scope;
  floor.rows.set(key, seal);
  const rights = { schema: "running-proof/v2", seal, qualification: true, daily: false, read: false, withdraw: false };
  main.rows.set(root + "-proof", rights);
  return { main, db, live, access, scope, root, floor, key, rights, review, ...seat,
    next: () => { i++; }, scheduled: () => seat.run("scheduled", signal) };
}

afterEach(() => vi.restoreAllMocks());

it("keeps installed capabilities absent even if generic gates are lifted", () => {
  start();
  vi.spyOn(gate, "runningVo2ReadEnabled").mockReturnValue(true);
  const h = fixture();
  expect(registeredRunningWorker(h.db, h.access.uid)).toBeUndefined();
  expect(registeredRunningWeb()).toBeUndefined();
  expect(() => liveScope(h.db, h.access, { ...h.live, witness: { ...h.live.witness, databaseId: h.access.databaseId } })).toThrow();
});

it("qualifies only a single approved date after successful scheduled health, then stops without a page", async () => {
  start();
  const h = fixture();
  await Promise.all([h.scheduled(), h.scheduled()]);
  expect(h.tally.urls).toEqual(["/metrics-service/metrics/maxmet/daily/2028-02-29/2028-02-29?sport=RUNNING"]);
  expect(h.tally).toMatchObject({ logins: 1, summaries: 4, sleep: 4, published: 4, secure: true });
  expect(h.review).toHaveBeenCalledWith(expect.objectContaining({ date: date(-1), unit: "mL/kg/min",
    result: { status: "measured", value: 45, precision: "rounded" } }));
  expect(h.main.rows.get(h.root)).toMatchObject({ revision: 2, pending: null, stopped: false, tracks: [] });
  expect(h.floor.rows.get(h.key)).toMatchObject({ revision: 2 });
  expect(JSON.stringify([...h.main.rows])).not.toMatch(/vo2Max|precision|mL\/kg|authorization|apiKey|Bearer/);
  expect([...h.main.rows.keys()].some(k => k.startsWith(h.root + "/days/"))).toBe(false);
  h.next();
  await h.scheduled();
  expect(h.tally.urls).toHaveLength(1);
});

it.each([
  ["empty", undefined, 204], ["empty array", [], 200], ["wrong date", [{ ...row, calendarDate: first }], 200],
  ["missing units", [{ sport: "RUNNING", generic: { calendarDate: date(-1), vo2MaxValue: 45 } }], 200],
  ["unit conflict", [{ ...row, unit: "L/min" }], 200], ["unscoped", [{ generic: row.generic }], 200],
  ["cycling", [{ ...row, sport: "CYCLING" }], 200], ["malformed precise", [{ ...row,
    generic: { ...row.generic, vo2MaxPreciseValue: 0 } }], 200],
  ["denied", [], 401], ["forbidden", [], 403], ["quota", [], 429], ["redirect", [], 302], ["unknown", [], 500],
] as const)("stops an inconclusive %s qualification", async (_, value, status) => {
  start();
  const h = fixture(fixtureResponse(value, status));
  await h.scheduled();
  expect(h.tally.urls).toHaveLength(1);
  expect(h.review).not.toHaveBeenCalled();
  expect(h.main.rows.get(h.root)).toMatchObject({ qualification: null, stopped: true, tracks: [] });
});

it.each([{ included: false }, { actualMicros: NaN }, { actualMicros: 5_000_000 }, { actualMicros: 8_000_000, warned: true },
  { actualMicros: 7_999_900, committedMicros: 100, warned: true }, { issuedAt: at(0) + 1 }, { expiresAt: at(0) },
  { independentReview: false }, { generation: 2 }, { termsVerified: false }, { leastPrivilege: false },
  { retentionApproved: false }, { scope: "wrong" }, { quotaVerified: false }, { storageBytes: 10 * 1024 ** 3 },
])("holds without affecting ordinary health on invalid authority %j", async patch => {
  start();
  const h = fixture(undefined, patch);
  expect((await h.scheduled()).status).toBe("nothing_new");
  expect(h.tally.urls).toHaveLength(0);
  expect(h.tally.published).toBe(4);
  expect(h.main.rows.has(h.root)).toBe(false);
});

it.each(["readerDeployed", "withdrawalTested", "foregroundSeconds", "acceptedReceipt"] as const)(
  "requires independent daily evidence for %s", key => {
    const h = fixture();
    const live: RunningLive = { ...h.live, role: "daily", permit: () => ({
      ...inventedPermit(h.scope, live, "a".repeat(64)), [key]: false,
    }) };
    expect(() => livePermit(live, h.scope, 1, "a".repeat(64))).toThrow();
  });

it.each(["lost commit", "floor conflict", "floor unavailable", "altered rights"])(
  "never sends on %s", async reason => {
    start();
    const h = fixture();
    if (reason === "lost commit") h.main.loseAck(h.root);
    if (reason === "floor conflict") h.floor.rows.set(h.key, { ...h.rights.seal, revision: 1 });
    if (reason === "floor unavailable") h.floor.loseAck(h.key);
    if (reason === "altered rights") h.main.rows.set(h.root + "-proof", { ...h.rights, daily: true });
    await h.scheduled();
    expect(h.tally.urls).toHaveLength(0);
    expect(h.review).not.toHaveBeenCalled();
  });

it("caps 720 elapsed hours across DST and week, month and year boundaries without a renewal", () => {
  const charges = Array.from({ length: 30 }, (_, i) => ({ date: date(i), through: at(i) }));
  expect(canBookRunning(charges, date(30), at(30) - 3600000)).toBe(false);
  expect(canBookRunning(charges, date(30), at(30) - 1)).toBe(false);
  expect(canBookRunning(charges, date(30), at(30))).toBe(true);
  expect(canBookRunning(charges, date(29), at(29) + 1)).toBe(false);
  for (let n = 30; n < 800; n++) {
    expect(canBookRunning(charges, date(n), at(n))).toBe(true);
    charges.shift();
    charges.push({ date: date(n), through: at(n) });
  }
});

it("retains the rolling charge and bounded history through revision 90 and beyond", async () => {
  start();
  const h = fixture();
  await h.scheduled();
  const receipt = h.review.mock.calls[0][0].receipt;
  const live: RunningLive = { ...h.live, role: "daily", permit: () => inventedPermit(h.scope, live, receipt) };
  const grant = h.root + "-proof";
  const rights = { ...h.main.rows.get(grant) as object, qualification: false, daily: true, read: true, withdraw: true };
  h.main.rows.set(grant, rights);
  let day = 0;
  const next = sourceFixture(h.db, h.access, live.now, async () =>
    fixtureResponse([{ sport: "RUNNING", generic: { unit: "mL/kg/min", calendarDate: date(day), vo2MaxValue: 46 } }]),
    { live });
  for (day = 1; day <= 65; day++) {
    h.next();
    await next.run("scheduled", signal);
  }
  const head = h.main.rows.get(h.root) as { revision: number; charges: unknown[]; tracks: unknown[]; truncated: boolean };
  expect(head.revision).toBe(132);
  expect(head.truncated).toBe(true);
  expect(head.charges).toHaveLength(30);
  expect(head.tracks).toHaveLength(27);
  expect(next.tally.urls).toHaveLength(65);
  expect(h.floor.rows.get(h.key)).toMatchObject({ revision: 132 });
  const before = structuredClone(head);
  h.main.rows.set(grant, rights);
  h.next();
  await next.run("scheduled", signal);
  expect(h.main.rows.get(h.root)).toEqual(before);
  expect(next.tally.urls).toHaveLength(65);
});

it.each([401, 403, 429, 502, 302, 200])("holds later daily checks after a failed or unqualified reply %i", async status => {
  start();
  const h = fixture();
  await h.scheduled();
  const receipt = h.review.mock.calls[0][0].receipt;
  const live: RunningLive = { ...h.live, role: "daily", permit: () => inventedPermit(h.scope, live, receipt) };
  const grant = h.root + "-proof";
  h.main.rows.set(grant, { ...h.main.rows.get(grant) as object, qualification: false, daily: true });
  const next = sourceFixture(h.db, h.access, live.now, async () => fixtureResponse([{ sport: "CYCLING",
    generic: { calendarDate: date(1), vo2MaxValue: 50, unit: "mL/kg/min" } }], status), { live });
  h.next();
  await next.run("scheduled", signal);
  h.next();
  await next.run("scheduled", signal);
  expect(next.tally.urls).toHaveLength(1);
  expect(h.main.rows.get(h.root)).toMatchObject({ stopped: true, pending: null });
  expect(next.tally.published).toBeGreaterThan(1);
});

it("redacts a withdrawn measurement if it recurs within the three-date lookback", async () => {
  start();
  vi.spyOn(gate, "runningVo2WithdrawalEnabled").mockReturnValue(true);
  const h = fixture();
  await h.scheduled();
  const receipt = h.review.mock.calls[0][0].receipt;
  const live: RunningLive = { ...h.live, role: "daily", permit: () => inventedPermit(h.scope, live, receipt) };
  const operator: RunningLive = { ...live, role: "withdraw", permit: () => inventedPermit(h.scope, operator, receipt) };
  const grant = h.root + "-proof";
  h.main.rows.set(grant, { ...h.main.rows.get(grant) as object, qualification: false, daily: true, withdraw: true });
  const next = sourceFixture(h.db, h.access, live.now, async () => fixtureResponse([{ sport: "RUNNING",
    generic: { calendarDate: date(1), vo2MaxValue: 51, unit: "mL/kg/min" } }]), { live });
  h.next();
  await next.run("scheduled", signal);
  const journal = liveJournal(h.db, h.access, operator);
  expect(await journal.withdraw(h.access.uid, date(1), 4, () => true)).toBe("withdrawn");
  h.next();
  await next.run("scheduled", signal);
  expect(h.main.rows.get(h.root + "/days/" + date(2))).toMatchObject({ outcome: { results: [
    { result: { status: "missing" } }, { result: { status: "withdrawn" } }, { result: { status: "missing" } },
  ] } });
  expect(JSON.stringify(h.main.rows.get(h.root + "/days/" + date(2)))).not.toContain('"value":51');
  expect(next.tally.urls).toHaveLength(2);
});
