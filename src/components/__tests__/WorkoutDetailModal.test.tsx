import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { excludeWorkout, restoreWorkout } from "@/services/workoutOverrides";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import type { HRChartDatum } from "@/utils/workoutHRChart";

import { qualifyGarminWorkout } from "@/utils/garminWorkout";
import { addedWires } from "@/lib/garmin/__tests__/addedKindFixtures";

const mockAuth = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useAuth", () => ({ useAuth: mockAuth }));
const { fetchSamples } = vi.hoisted(() => ({ fetchSamples: vi.fn() }));
vi.mock("@/services/hrStream", () => ({ fetchHRStream: fetchSamples }));
vi.mock("@/services/workoutOverrides", () => ({ excludeWorkout: vi.fn(), restoreWorkout: vi.fn() }));
vi.mock("@/hooks/useManualActivityActions", () => ({ useManualActivityActions: () => ({ remove: vi.fn() }) }));
vi.mock("@/components/manualActivity/ManualActivityModal", () => ({ ManualActivityModal: () => null }));
vi.mock("next/dynamic", () => ({
  default: () => ({ data }: { data: HRChartDatum[] }) => <output aria-label="Heart rate trace">{data.map(({ hr }) => hr).join(", ")}</output>,
}));

import { WorkoutDetailModal } from "../WorkoutDetailModal";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const appleWorkout = {
  workoutId: "apple-strength", displayType: "Strength Training", activityType: "traditionalStrengthTraining",
  sourceProvider: "apple", sourceName: "Apple Watch",
  startDate: new Date("2026-11-30T13:00:00Z"), endDate: new Date("2026-11-30T13:45:00Z"),
  durationSeconds: 2700, avgHeartRate: 111, calories: 205,
} as HealthWorkout;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  fetchSamples.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

async function show(workout = appleWorkout) {
  await act(async () => root.render(<WorkoutDetailModal workout={workout} override={null} userId="owner" maxHr={185} restingHr={60}
    onClose={() => {}} onExcludeChange={() => {}} />));
}

const region = (label: string) => host.querySelector('[aria-label="' + label + '"]');

it("renders actual Apple facts and separate unavailable states without a sample read", async () => {
  await show();
  expect(host.textContent).toContain("45:00");
  expect(host.textContent).toContain("111 bpm");
  expect(region("Plan & Actual")?.textContent).toContain("Recorded activity: Strength Training");
  expect(region("Plan & Actual")?.textContent).toContain("No verified plan association");
  expect(region("Training Effect")?.textContent).toContain("AerobicUnavailableAnaerobicUnavailable");
  expect(region("Training Effect")?.textContent).toContain("Activity calories205 kcal");
  expect(region("Recorded samples")?.textContent).toContain("Heart-rate trace unavailable");
  expect(host.textContent).not.toContain("Max HR");
  expect(fetchSamples).not.toHaveBeenCalled();
});

it("shows a trace only from enough valid existing samples and clears it for a different record", async () => {
  fetchSamples.mockResolvedValueOnce([
    { timestamp: "2026-11-30T13:01:00Z", hr: 101 },
    { timestamp: "invalid", hr: 180 },
    { timestamp: "2026-11-30T13:02:00Z", hr: 115 },
  ]);
  await show({ ...appleWorkout, hasHRStream: true });
  expect(fetchSamples).toHaveBeenCalledExactlyOnceWith("owner", "apple-strength");
  expect(region("Heart rate trace")?.textContent).toBe("101, 115");
  expect(region("Training Effect")?.textContent).toContain("AerobicUnavailableAnaerobicUnavailable");

  fetchSamples.mockResolvedValueOnce([{ timestamp: "2026-11-30T13:01:00Z", hr: 105 }]);
  await show({ ...appleWorkout, workoutId: "second-apple", hasHRStream: true });
  expect(fetchSamples).toHaveBeenLastCalledWith("owner", "second-apple");
  expect(region("Recorded samples")?.textContent).toContain("Heart-rate trace unavailable");
  expect(region("Heart rate trace")).toBeNull();
});

it.each([
  ["traditionalStrengthTraining", "Workout", "Strength Training"],
  ["pilates", "Workout", "Pilates"],
  ["high_intensity_interval_training", "Workout", "HIIT"],
  ["walking", "Walking", "Walking"],
  ["cycling", "Workout", "Cycling"],
  ["other", "Workout", "Workout"],
  ["workout", "Workout", "Workout"],
  ["unknown", "Workout", "Workout"],
  ["", "", "Workout"],
])("uses qualified evidence for %s across the dialog and recorded activity", async (activityType, displayType, title) => {
  await show({ ...appleWorkout, displayType, activityType });
  expect(host.querySelector("[role=dialog]")?.getAttribute("aria-labelledby")).toBe("workout-detail-title");
  expect(host.querySelector("#workout-detail-title")?.textContent).toBe(title);
  expect(region("Plan & Actual")?.textContent).toContain("Recorded activity: " + title);
});

it("preserves the manual name and qualified title if optional evidence fails", async () => {
  await show({ ...appleWorkout, entrySource: "manual", customTitle: "My circuit" });
  expect(host.querySelector("#workout-detail-title")?.textContent).toBe("My circuit");
  expect(region("Plan & Actual")?.textContent).toContain("Recorded activity: My circuit");
  const error = new Error("Synthetic reader failure");
  fetchSamples.mockRejectedValueOnce(error);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await show({ ...appleWorkout, displayType: "Workout", hasHRStream: true });
    expect(log).toHaveBeenCalledWith("Failed to load HR stream", error);
    expect(host.querySelector("#workout-detail-title")?.textContent).toBe("Strength Training");
    expect(region("Recorded samples")?.textContent).toContain("Recorded heart-rate samples could not be loaded.");
  } finally {
    log.mockRestore();
  }
});

describe("save feedback", () => {
  const UNCONFIRMED = "This change wasn't confirmed. Check your connection and try again.";
  const onClose = vi.fn();
  const onExcludeChange = vi.fn();
  const override = (isExcluded: boolean) => ({ workoutId: "apple-strength", isExcluded }) as WorkoutOverride;
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    onClose.mockReset();
    onExcludeChange.mockReset();
    vi.mocked(excludeWorkout).mockReset();
    vi.mocked(restoreWorkout).mockReset();
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => logged.mockRestore());

  const showWith = (value: WorkoutOverride | null) => act(async () => root.render(
    <WorkoutDetailModal workout={appleWorkout} override={value} userId="owner" maxHr={185} restingHr={60}
      onClose={onClose} onExcludeChange={onExcludeChange} />));
  const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label)!;
  const press = (label: string) => act(async () => button(label).click());
  const alerts = () => [...host.querySelectorAll('[role="alert"]')].map((item) => item.textContent);

  it("keeps the confirmation open after a failed exclusion and excludes on retry", async () => {
    vi.mocked(excludeWorkout).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(override(true));
    await showWith(null);
    await press("Exclude Workout");
    await press("Exclude");
    expect(alerts()).toEqual([UNCONFIRMED]);
    expect(host.textContent).toContain("Exclude this workout?");
    expect(onExcludeChange).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await press("Exclude");
    expect(excludeWorkout).toHaveBeenCalledTimes(2);
    expect(onExcludeChange).toHaveBeenCalledExactlyOnceWith("apple-strength", override(true));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows a failed restore and keeps the workout open", async () => {
    vi.mocked(restoreWorkout).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(null);
    await showWith(override(true));
    await press("Restore Workout");
    expect(alerts()).toEqual([UNCONFIRMED]);
    expect(onClose).not.toHaveBeenCalled();

    await press("Restore Workout");
    expect(onExcludeChange).toHaveBeenCalledExactlyOnceWith("apple-strength", null);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cannot be closed or cancelled while a save is running", async () => {
    let finish!: (value: WorkoutOverride) => void;
    vi.mocked(excludeWorkout).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await showWith(null);
    await press("Exclude Workout");
    await press("Exclude");
    const dialog = host.querySelector<HTMLElement>("[role=dialog]")!;
    await press("Cancel");
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[aria-label="Close workout details"]')!.click();
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      dialog.parentElement!.click();
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Exclude this workout?");

    await act(async () => finish(override(true)));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("published Garmin non-run HR", () => {
  const request = vi.fn();
  const session = { uid: "owner", getIdToken: vi.fn(async () => "fixture") };
  const isSessionCurrent = (epoch: number) => epoch === auth.sessionEpoch;
  const auth = { user: session, authorizationStatus: "authorized", sessionEpoch: 1, isSessionCurrent };
  const pilates = qualifyGarminWorkout(addedWires.pilates);
  const trace = () => region("Heart rate trace")?.textContent;
  const samples = (w: HealthWorkout, count = 3) => Array.from({ length: count }, (_, i) => ({
    timestamp: new Date(+w.startDate + 1000 * i).toISOString(), hr: i === 1 ? 199 : 112,
  }));
  const response = (w: HealthWorkout, stream: unknown = { status: "available", values: samples(w) }) =>
    Response.json({ activeGeneration: w.activeGeneration, publicationRevision: w.publicationRevision,
      laps: [], projection: { geometry: { status: "unavailable" }, hrStream: stream } });
  beforeEach(() => {
    Object.assign(auth, { user: session, authorizationStatus: "authorized", sessionEpoch: 1 });
    mockAuth.mockReturnValue(auth);
    request.mockReset();
    vi.stubGlobal("fetch", request);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    expect(fetchSamples).not.toHaveBeenCalled();
    for (const [url] of request.mock.calls) expect(url).toMatch(/^\/api\/garmin\/workouts\/settled-detail\?id=/);
  });

  it.each(["pilates", "hiit", "strength", "cycling"] as const)("reads only selected %s without GPS, laps or native flags", async kind => {
    const row = qualifyGarminWorkout(addedWires[kind]);
    request.mockResolvedValueOnce(response(row));
    await show(row);
    await show({ ...row });
    expect(request).toHaveBeenCalledExactlyOnceWith("/api/garmin/workouts/settled-detail?id=" + row.workoutId,
      expect.objectContaining({ cache: "no-store", credentials: "omit", redirect: "error" }));
    expect(trace()).toBe("112, 199, 112");
    expect(region("Recorded samples")?.textContent).toContain("0:02 covered · max HR 185 bpm, resting 60 bpm");
    expect(host.textContent).toContain("Avg HR estimate");
    expect(host.textContent).not.toContain("Streamed HR");
  });

  it.each([0, 434])("shows measured %i active kcal alongside the original HR trace", async calories => {
    request.mockResolvedValueOnce(response(pilates));
    await show({ ...pilates, calories });
    expect(host.textContent).toContain(calories + " kcal");
    expect(trace()).toBe("112, 199, 112");
  });

  it("keeps a one-second HIIT spike in a dense workout", async () => {
    const row = qualifyGarminWorkout(addedWires.hiit);
    request.mockResolvedValueOnce(response(row, { status: "available", values: samples(row, 1001) }));
    await show(row);
    expect(trace()?.split(", ")).toHaveLength(1001);
    expect(trace()).toContain("199");
  });

  it.each([
    { status: "unavailable" }, { status: "available", values: [] },
    { status: "available", values: samples(pilates, 1) },
    { status: "available", values: Array(2).fill(samples(pilates)[0]) },
    { status: "available", values: samples(pilates).map(s => ({ ...s, hr: 250 })) },
  ])("withholds insufficient evidence %# while retaining the summary", async stream => {
    request.mockResolvedValueOnce(response(pilates, stream));
    await show(pilates);
    expect(trace()).toBeUndefined();
    expect(host.textContent).toContain("98 bpm");
    expect(host.textContent).toContain("trace unavailable");
    expect(host.textContent).not.toContain("HR reserve zones");
  });

  it.each([
    { status: "partial", values: samples(pilates) }, { status: "unsupported" },
    { status: "available", values: samples(pilates).reverse() },
    { status: "available", values: [...samples(pilates), { hr: 162, timestamp: "bad" }] },
    { status: "available", values: [...samples(pilates), { ...samples(pilates)[2], hr: "170" }] },
  ])("rejects malformed or incomplete observations %# as a whole", async stream => {
    request.mockResolvedValueOnce(response(pilates, stream));
    await show(pilates);
    expect(trace()).toBeUndefined();
    expect(host.textContent).toContain("could not be loaded");
  });

  it.each([403, 404, 409, 503, 206])("handles HTTP %i and retries only on request", async status => {
    request.mockResolvedValueOnce(Response.json(await response(pilates).json(), { status }))
      .mockResolvedValueOnce(response(pilates));
    await show(pilates);
    expect(trace()).toBeUndefined();
    expect(host.textContent).toContain("98 bpm");
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => region("Recorded samples")!.querySelector("button")!.click());
    expect(trace()).toContain("199");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([{ publicationRevision: 2 }, { activeGeneration: "9".repeat(64) }])("rejects mismatched response %#", async change => {
    request.mockResolvedValueOnce(response({ ...pilates, ...change }));
    await show(pilates);
    expect(trace()).toBeUndefined();
    expect(host.textContent).toContain("could not be loaded");
  });

  it.each([{ publicationRevision: 2 }, { activeGeneration: "9".repeat(64) }, { workoutId: addedWires.strength.workoutId }])(
    "aborts and ignores late responses after selection change %#", async change => {
      const pending = Promise.withResolvers<Response>();
      request.mockReturnValueOnce(pending.promise);
      await show(pilates);
      expect(host.textContent).toContain("Loading recorded");
      const next = { ...pilates, ...change };
      request.mockResolvedValueOnce(response(next, { status: "unavailable" }));
      await show(next);
      expect(request.mock.calls[0][1].signal.aborted).toBe(true);
      await act(async () => pending.resolve(response(pilates)));
      expect(trace()).toBeUndefined();
      expect(host.textContent).toContain("trace unavailable");
    });

  it("retirements clear both rendered and pending samples, even on same-owner login", async () => {
    request.mockResolvedValueOnce(response(pilates)).mockReturnValueOnce(new Promise(() => {}));
    await show(pilates);
    expect(trace()).toContain("199");
    auth.sessionEpoch++;
    await show(pilates);
    expect(trace()).toBeUndefined();
    auth.user = { ...session, uid: "other" };
    await show(pilates);
    expect(request.mock.calls[1][1].signal.aborted).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("aborts on close before token resolution without a dispatch", async () => {
    const token = Promise.withResolvers<string>();
    session.getIdToken.mockReturnValueOnce(token.promise);
    await show(pilates);
    await act(async () => root.render(null));
    await act(async () => token.resolve("fixture"));
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects unauthorized, malformed, withdrawn and manual selections", async () => {
    auth.authorizationStatus = "unauthorized";
    await show(pilates);
    auth.authorizationStatus = "authorized";
    for (const change of [{ workoutId: "bad" }, { activeGeneration: "bad" }, { publicationRevision: 0 },
      { publicationStatus: "withdrawn" as const }, { entrySource: "manual" as const }]) {
      await show({ ...pilates, ...change, hasHRStream: true });
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("retires a stale calendar selection after a history refresh", async () => {
    request.mockResolvedValueOnce(response(pilates));
    await show(pilates);
    expect(trace()).toContain("199");
    await act(async () => root.render(<WorkoutDetailModal workout={pilates} override={null}
      userId="owner" maxHr={185} restingHr={60} effectiveWorkouts={[]} onClose={vi.fn()} onExcludeChange={vi.fn()} />));
    expect(trace()).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("retires visible samples when the published row is withdrawn", async () => {
    request.mockResolvedValueOnce(response(pilates));
    await show(pilates);
    expect(trace()).toContain("199");
    await show({ ...pilates, publicationStatus: "withdrawn" });
    expect(trace()).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
