import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { decodeQualifiedWorkoutSummary } from "@/lib/garmin/readQualifiedWorkoutSummary";
import {
  createQualifiedWorkoutDetailScope, selectQualifiedWorkoutDetailPresentation, type QualifiedWorkoutDetailScope,
} from "@/utils/reporting/qualifiedWorkoutDetail";
import { activity } from "@/utils/reporting/__tests__/fixtures";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { QualifiedWorkoutFacts } from "../QualifiedWorkoutFacts";
import { useQualifiedWorkoutDetail } from "../useQualifiedWorkoutDetail";

const binding = { sessionEpoch: "owner-session-1", workoutId: "original-canonical-id", associationRevision: "r1" };
const display = { distanceUnit: "mi", locale: "en-US", timeZone: "America/New_York" } as const;
const full = {
  source: "Garmin", sport: "outdoor-running", startUtc: "2026-06-01T11:00:00.000Z",
  recordedDistanceM: 8046.72, elapsedSeconds: 2500, timerSeconds: 2410,
} as const;
const token = vi.fn<() => Promise<string | undefined>>();
const request = vi.fn<typeof fetch>();
const scope = () => createQualifiedWorkoutDetailScope(binding);
let root: Root;
let container: HTMLDivElement;

function response(summary: Record<string, unknown> | null) {
  return new Response(JSON.stringify({ summary }), {
    headers: { "content-type": "application/json", "cache-control": "private, no-store" },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function Detail({ current }: { current: QualifiedWorkoutDetailScope | null }) {
  const completed = useQualifiedWorkoutDetail(current, token);
  return <QualifiedWorkoutFacts presentation={selectQualifiedWorkoutDetailPresentation(current, completed, display)} />;
}

const render = (current: QualifiedWorkoutDetailScope | null) => act(async () => {
  root.render(<StrictMode><Detail current={current} /></StrictMode>);
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", request.mockReset());
  token.mockReset().mockResolvedValue("synthetic-token");
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it.each([null, { ...full, recordedDistanceM: "8046.72" }, { ...full, unknownField: 12 }, { ...full, timerSeconds: 2501 }])(
  "omits absent or invalid summaries without replacing the canonical view",
  async (invalid) => {
    request.mockResolvedValueOnce(response(invalid));
    await render(scope());
    expect(container.textContent).toBe("");
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it("renders four independent facts, then clears on withdrawal and renders timer-only for a new association", async () => {
  request.mockResolvedValueOnce(response(full))
    .mockResolvedValueOnce(response({ source: full.source, sport: full.sport, timerSeconds: 2410 }));
  const original = scope();
  await render(null);
  expect(token).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();

  await render(original);
  expect(token).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "/api/garmin/workouts/qualified-summary?workoutId=original-canonical-id",
    expect.objectContaining({ method: "GET", cache: "no-store", credentials: "omit" }),
  );
  expect([...container.querySelectorAll("dt")].map((node) => node.textContent)).toEqual([
    "Recorded start", "Recorded distance", "Elapsed time", "Timer time",
  ]);
  expect(container.querySelector("time")?.dateTime).toBe("2026-06-01T11:00:00.000Z");
  expect(container.textContent).toContain("5.00 mi");
  expect(container.textContent).toContain("41:40");
  expect(container.textContent).toContain("40:10");

  await render(null);
  expect(container.textContent).toBe("");
  expect(request).toHaveBeenCalledTimes(1);
  await render(createQualifiedWorkoutDetailScope({ ...binding, associationRevision: "r2" }));
  expect([...container.querySelectorAll("dt")].map((node) => node.textContent)).toEqual(["Timer time"]);
});

it("discards a late token after sign-out and navigation", async () => {
  const pending = deferred<string>();
  token.mockReturnValueOnce(pending.promise);
  await render(scope());
  await render(null);
  await act(async () => pending.resolve("older-session-token"));
  expect(container.textContent).toBe("");
  expect(request).not.toHaveBeenCalled();
});

it.each([
  ["workout change", { workoutId: "other-original-id" }],
  ["owner-session change", { sessionEpoch: "owner-session-2" }],
  ["link undo", { associationRevision: "undone" }],
  ["reopen same owner and workout", {}],
])("aborts and discards stale facts on %s", async (_label, change) => {
  const pending = deferred<Response>();
  request.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response(null));
  await render(scope());
  const signal = request.mock.calls[0][1]?.signal;
  await render(createQualifiedWorkoutDetailScope({ ...binding, ...change }));
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve(response(full)));
  expect(container.textContent).toBe("");
});

it("keeps a 4.98-mile recorded companion separate from the 5.00-mile effective original and its associations", () => {
  const original = activity(binding.workoutId, new Date(full.startUtc), { distanceMiles: 4.96 });
  const correction: WorkoutOverride = {
    workoutId: original.workoutId, userId: "fixture", isExcluded: false, excludedAt: null, excludedReason: null,
    distanceMilesOverride: 5, durationSecondsOverride: null, runTypeOverride: null, updatedAt: full.startUtc,
  };
  const canonical = selectEffectiveWorkouts([original], { [original.workoutId]: correction });
  const associations = new Map([[original.workoutId, { planEntry: "plan-entry", shoeId: null }]]);
  const current = scope();
  const summary = decodeQualifiedWorkoutSummary({ summary: { ...full, recordedDistanceM: 8014.53312 } });
  const completed = { scope: current, summary };
  expect(selectQualifiedWorkoutDetailPresentation(current, completed, display)?.facts).toContainEqual({
    label: "Recorded distance", value: "4.98 mi",
  });
  expect(selectQualifiedWorkoutDetailPresentation(current, completed, { ...display, distanceUnit: "km" })?.facts)
    .toContainEqual({ label: "Recorded distance", value: "8.01 km" });
  expect(selectQualifiedWorkoutDetailPresentation(scope(), completed, display)).toBeNull();
  expect(canonical.map(({ workoutId, distanceMiles }) => ({ workoutId, distanceMiles })))
    .toEqual([{ workoutId: binding.workoutId, distanceMiles: 5 }]);
  expect(associations.get(canonical[0].workoutId)).toEqual({ planEntry: "plan-entry", shoeId: null });
  expect(original.distanceMiles).toBe(4.96);
});
