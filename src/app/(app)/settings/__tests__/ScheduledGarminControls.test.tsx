import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "firebase/auth";
import type { SyncStatus } from "@/services/garminSyncClient";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ sync: vi.fn() }));
vi.mock("@/services/garminSyncClient", () => ({ garminSyncStatus: h.sync }));

import { ScheduledGarminControls } from "../ScheduledGarminControls";

const user = { uid: "synthetic-owner" } as User;
const ready: SyncStatus = {
  paused: false, hourly: true, firstArmed: true, firstStarted: true, firstSettled: true, running: false,
  last: null, issues: [], estimatedCost: 1.5, budgetMonth: "2026-12", budgetWarning: false, budgetStopped: false,
};
const result = (extra: Partial<NonNullable<SyncStatus["last"]>> = {}): NonNullable<SyncStatus["last"]> => ({
  status: "nothing_new", importedActivityIds: [], issues: [], ranAt: "2026-12-22T14:05:00.000Z", ...extra,
});

let container: HTMLDivElement;
let root: Root;
const refresh = vi.fn(async () => {});
beforeEach(() => {
  h.sync.mockReset().mockResolvedValue(ready);
  refresh.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function show(status?: Partial<SyncStatus>) {
  if (status) h.sync.mockResolvedValue({ ...ready, ...status });
  await act(async () => root.render(<ScheduledGarminControls user={user} refresh={refresh} />));
}
const button = (name: string) =>
  [...container.querySelectorAll("button")].find(item => item.textContent === name);
const click = (name: string) => act(async () => button(name)!.click());
const actions = () => h.sync.mock.calls.map(call => call[1]);

describe("Scheduled Garmin controls", () => {
  it("explains every new run skip and delay reason in plain text", async () => {
    const reasons = ["manual_entry", "not_original", "file_mismatch", "file_unsupported", "over_limit",
      "already_recorded", "decoder_unavailable"] as const;
    await show({ issues: reasons.map((reason, i) => ({
      id: String(i + 1), startMs: 1798000000000, reason,
      state: reason === "decoder_unavailable" ? "deferred" : "skipped",
    })) });
    const messages = [...container.querySelectorAll("li p")].map(node => node.textContent);
    expect(messages).toEqual([
      expect.stringMatching(/entered manually/), expect.stringMatching(/original recording/),
      expect.stringMatching(/does not match/), expect.stringMatching(/recording format/),
      expect.stringMatching(/6-hour or 150 km/), expect.stringMatching(/already covers/),
      expect.stringMatching(/temporarily unavailable/),
    ]);
  });

  it("reads the status once on mount without starting a sync", async () => {
    await show();
    expect(h.sync).toHaveBeenCalledExactlyOnceWith(user, "status", expect.any(AbortSignal));
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ["Daily sync on", {}],
    ["Sync paused", { paused: true }],
    ["Sync in progress", { running: true }],
  ])("states %s in words", async (text, status) => {
    await show(status);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(text);
  });

  it.each([
    ["paused", { paused: true }],
    ["running", { running: true }],
    ["stopped by the budget", { budgetStopped: true }],
  ])("disables Sync Now while %s", async (_name, status) => {
    await show(status);
    expect(button("Sync Now")!.disabled).toBe(true);
    await click("Sync Now");
    expect(actions()).toEqual(["status"]);
  });

  it("disables Sync Now until a status arrives, then runs one manual sync per click", async () => {
    let arrive!: (status: SyncStatus) => void;
    h.sync.mockReturnValueOnce(new Promise<SyncStatus>(resolve => { arrive = resolve; }));
    await show();
    expect(button("Sync Now")!.disabled).toBe(true);
    await act(async () => arrive(ready));
    expect(button("Sync Now")!.disabled).toBe(false);
    await click("Sync Now");
    expect(actions()).toEqual(["status", "manual"]);
  });

  it("offers Pause or Resume only for scheduled sync and sends the matching action", async () => {
    await show({ hourly: false });
    expect(button("Pause sync")).toBeUndefined();
    expect(button("Resume sync")).toBeUndefined();
    h.sync.mockResolvedValue({ ...ready, paused: true });
    await click("Check status");
    expect(button("Pause sync")).toBeUndefined();
    h.sync.mockResolvedValue(ready);
    await click("Resume sync");
    expect(button("Resume sync")).toBeUndefined();
    await click("Pause sync");
    expect(actions()).toEqual(["status", "status", "resume", "pause"]);
  });

  it("offers the first import, then its verification, but never both", async () => {
    await show({ firstStarted: false, firstSettled: false, paused: true, hourly: false });
    expect(button("Verify first import")).toBeUndefined();
    h.sync.mockResolvedValue({ ...ready, firstSettled: false, paused: true, hourly: false });
    await click("Import December 22 run");
    expect(button("Import December 22 run")).toBeUndefined();
    await click("Verify first import");
    expect(actions()).toEqual(["status", "one_time", "reconcile_first"]);
  });

  it("lists each skipped or deferred activity with its date, ID, state and exact reason", async () => {
    await show({ issues: [
      { id: "25474549910", startMs: Date.parse("2026-12-21T12:00:00Z"), state: "skipped", reason: "excluded" },
      { id: "25474700316", startMs: Date.parse("2026-12-22T03:30:00Z"), state: "deferred", reason: "incomplete_discovery" },
    ] });
    const rows = [...container.querySelectorAll('ul[aria-label="Skipped and deferred Garmin activities"] > li')]
      .map(row => row.textContent);
    expect(rows).toHaveLength(2);
    // Eastern time, including the row that is already the next day in UTC.
    for (const text of ["Dec 21, 2026", "7:00", "25474549910", "skipped", "This activity is excluded from Garmin Sync."])
      expect(rows[0]).toContain(text);
    for (const text of ["Dec 21, 2026", "10:30", "25474700316", "deferred",
      "Garmin did not return a complete activity list. The checkpoint was preserved."]) expect(rows[1]).toContain(text);
  });

  it("omits the list when there is nothing to explain", async () => {
    await show();
    expect(container.querySelector("ul")).toBeNull();
  });

  it("explains the last check's error and prefers the result of the current action", async () => {
    await show({ last: result({ status: "failed", errorCode: "provider_unavailable" }),
      result: result({ status: "deferred", errorCode: "manual_limit" }) });
    expect(container.textContent).toContain("Last check");
    expect(container.textContent).toContain("deferred");
    expect([...container.querySelectorAll('[role="status"]')].map(item => item.textContent))
      .toContain("Manual checks are limited to two per day with ten minutes between checks.");
    expect(container.textContent).not.toContain("Garmin could not complete the request.");
  });

  it.each([
    ["warns", { budgetWarning: true, estimatedCost: 5.2 }, "Estimated Garmin Sync cost has passed $5 this month.", "$5.20 of $10"],
    ["reports a stop instead of a warning", { budgetWarning: true, budgetStopped: true, estimatedCost: 8 },
      "New sync work has stopped at the $8 monthly threshold.", "$8.00 of $10"],
  ])("%s about cost in one alert", async (_name, status, message, cost) => {
    await show(status);
    expect([...container.querySelectorAll('[role="alert"]')].map(item => item.textContent)).toEqual([message]);
    expect(container.textContent).toContain("Estimated cost for 2026-12");
    expect(container.textContent).toContain(cost);
  });

  it("reports the daily health check apart from workouts, and nothing for a worker without it", async () => {
    await show();
    expect(container.textContent).not.toContain("Daily health");
    const health = (last: NonNullable<SyncStatus["health"]>["last"]) => ({ health: { last, newestStored: null, monthPulls: 1 } });
    h.sync.mockResolvedValue({ ...ready, ...health({ status: "stored", days: 3, ranAt: "2026-12-24T14:07:00.000Z" }) });
    await click("Check status");
    for (const text of ["Daily health check", "Dec 24, 2026", "9:07", "3 days updated"]) expect(container.textContent).toContain(text);
    h.sync.mockResolvedValue({ ...ready, last: result(),
      ...health({ status: "failed", days: 0, errorCode: "provider_unavailable", ranAt: "2026-12-24T14:07:00.000Z" }) });
    await click("Check status");
    expect(container.textContent).toContain("Daily health was not updated. Garmin could not complete the request.");
    expect(container.textContent).toContain("nothing new");
  });

  it("raises an alert when unavailable and still allows a status check", async () => {
    h.sync.mockRejectedValueOnce(new Error("synthetic outage"));
    await show();
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toBe("Garmin Sync is unavailable. Workout editing is available separately.");
    expect(button("Sync Now")!.disabled).toBe(true);
    await click("Check status");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(button("Sync Now")!.disabled).toBe(false);
  });

  it("refreshes workouts once after an import and not after an empty check", async () => {
    await show();
    h.sync.mockResolvedValue({ ...ready, result: result() });
    await click("Sync Now");
    expect(refresh).not.toHaveBeenCalled();
    h.sync.mockResolvedValue({ ...ready, result: result({ status: "imported", importedActivityIds: ["25474794652"] }) });
    await click("Sync Now");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("aborts a pending request on unmount and ignores its late result", async () => {
    let arrive!: (status: SyncStatus) => void;
    h.sync.mockReturnValueOnce(new Promise<SyncStatus>(resolve => { arrive = resolve; }));
    await show();
    const signal = h.sync.mock.calls[0][2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    act(() => root.unmount());
    expect(signal.aborted).toBe(true);
    await act(async () => arrive({ ...ready, result: result({ status: "imported" }) }));
    expect(refresh).not.toHaveBeenCalled();
    root = createRoot(container);
  });
});

it.each([["2026-12-07", "Searching older activities through 2026-12-22."], [null, "Search complete."]] as const)(
  "shows the owner backfill cursor %s", async (nextDate, label) => {
    await show({ backfill: { throughDate: "2026-12-22", nextDate } });
    expect(Array.from(container.querySelectorAll("p"), p => p.textContent)).toContain(label);
  });

it.each([[0, "Nothing waiting."], [80, "80 activities still waiting to import."]] as const)(
  "distinguishes a finished search from %s unfinished imports", async (waiting, label) => {
    await show({ backfill: { throughDate: "2026-12-22", nextDate: null, waiting, catchUpFrom: "2026-12-02" } });
    expect(container.textContent).toContain("Search complete. " + label);
    expect(container.textContent).toContain("Still checking older dates from 2026-12-02.");
  });
it("shows a daily gap even without an armed range", async () => {
  await show({ catchUpFrom: "2026-12-05" });
  expect(container.textContent).toContain("Still checking older dates from 2026-12-05.");
  expect(container.textContent).not.toContain("Search complete.");
});

it.each([1,2])("labels %i pending imports with agreement", async waiting => {
  await show({backfill:{waiting, throughDate:"2026-12-12", nextDate:null}});
  expect(container.textContent).toContain(waiting === 1 ? "1 activity still waiting" : "2 activities still waiting");
  expect(container.textContent).toContain("Pending imports");
});
it("does not treat a schedule as a successful import", async () => {
  await show({last:result({status:"failed",errorCode:"provider_unavailable"})});
  expect(container.textContent).toContain("9:07 AM Eastern");
  expect(container.textContent).toContain("Failed check");
  expect(container.textContent).not.toContain("Last successful import");
});
it("shows a known successful import separately", async () => {
  await show({last:result({status:"imported"})});
  expect(container.textContent).toContain("Last successful import");
});
it("refreshes health once without a workout refresh", async () => {
  const {watchHealthStored} = await import("@/utils/healthSyncEvents");
  const signal = vi.fn(), stop = watchHealthStored(user.uid,signal);
  try {
    await show();
    h.sync.mockResolvedValue({...ready, result:result(), health:{last:{status:"stored",days:1,ranAt:"2026-12-26T14:07:00.000Z"}, newestStored:"2026-12-22"}});
    await click("Sync Now");
    await click("Check status");
    expect(signal).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Health coverage through");
  } finally { stop(); }
});
