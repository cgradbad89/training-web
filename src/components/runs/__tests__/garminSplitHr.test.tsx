import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { DetailProjection } from "@/types/workoutDetail";
import { reviewActiveMiles } from "@/lib/garmin/garminActiveMileReview.server";
import { splitRecording } from "@/lib/garmin/__tests__/splitRecording";
import { GarminSplitView } from "@/components/GarminSplitView";
import { RunActivityModal } from "../RunActivityModal";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ports = vi.hoisted(() => ({ route: vi.fn(), native: vi.fn(), history: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "test-owner" } }) }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: ports.history }));
vi.mock("@/utils/routeCache", () => ({ getRoutePoints: ports.route }));
vi.mock("@/utils/mileSplitsCache", () => ({ getMileSplits: ports.native }));

function mounted() {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const root = createRoot(element);
  return { root, element, close: () => { act(() => root.unmount()); element.remove(); } };
}

const context = { overrides: {}, withdrawnWorkoutIds: new Set(), workoutsResolution: "success",
  overridesResolution: "success", workoutsHistoryComplete: true };

it("reuses the planned run modal's one projection and retires the displayed measurement", async () => {
  const { run, projection, summary, detail } = splitRecording();
  projection.splitHeartRate = reviewActiveMiles(summary, summary, detail, projection, false, 95);
  ports.route.mockImplementation(async (_uid, _id, options: { onPublishedProjection: (p: DetailProjection) => void }) => {
    options.onPublishedProjection(projection);
    return [];
  });
  ports.history.mockReturnValue({ ...context, workouts: [run] });
  const { root, element, close } = mounted();
  const render = () => act(async () => root.render(<RunActivityModal isOpen onClose={() => {}} status="met"
    matchedRun={run} sessionDate={run.startDate}
    plannedEntry={{ targetHeartRate: 135, id: "planned", weekIndex: 1, weekday: 1, dayOfWeek: 0, distanceMiles: 10, runType: "outdoor" }} />));
  try {
    await render();
    const scroll = element.querySelector<HTMLElement>('[role="region"][aria-label="Planned and actual run"]');
    expect(scroll?.tabIndex).toBe(0);
    expect(scroll?.querySelectorAll("tbody tr")).toHaveLength(10);
    expect(element.querySelectorAll("th")[3].getAttribute("aria-label")).toBe("Heart rate");
    expect(element.textContent).toContain("120 bpm");
    expect(element.textContent).toContain("138 bpm (over target)");
    ports.history.mockReturnValue({ ...context, workouts: [run], withdrawnWorkoutIds: new Set([run.workoutId]) });
    await render();
    expect(element.querySelector("table")).toBeNull();
    ports.history.mockReturnValue({ ...context, workouts: [{ ...run, publicationRevision: 2 }] });
    await render();
    expect(element.textContent).not.toContain("120 bpm");
    expect(ports.route).toHaveBeenCalledOnce();
    expect(ports.native).not.toHaveBeenCalled();
  } finally { close(); }
});

it("compares only fully observed miles with the rounded target and preserves two bpm grace", () => {
  const { run, projection, summary, detail } = splitRecording({ miles: 3, seconds: 1800,
    read: t => t < 600000 ? 137 : t < 1200000 ? 138 : t === 1500000 ? undefined : 180 });
  projection.splitHeartRate = reviewActiveMiles(summary, summary, detail, projection, false, 95);
  ports.history.mockReturnValue({ ...context, workouts: [run] });
  const { root, element, close } = mounted();
  try {
    act(() => root.render(<GarminSplitView run={run} projection={projection} loading={false}
      hrTarget={{ minBpm: null, maxBpm: 135 }} />));
    const rows = element.querySelectorAll("tbody tr");
    expect(rows[0].textContent).toContain("137 bpm");
    expect(rows[0].textContent).not.toContain("over target");
    expect(rows[1].textContent).toContain("138 bpm (over target)");
    expect(rows[2].textContent).toContain("98% covered");
    expect(rows[2].textContent).toContain("180 bpm");
    expect(rows[2].textContent).not.toContain("over target");
  } finally { close(); }
});

it("labels partial active-time HR without applying whole-mile target flags", () => {
  const { run, summary, detail, projection } = splitRecording({ miles: 1, seconds: 600,
    read: t => t >= 60000 && t < 102000 ? undefined : 150 });
  ports.history.mockReturnValue({ ...context, workouts: [run] });
  const { root, element, close } = mounted();
  try {
    for (const minimum of [90, 95] as const) {
      const splitHeartRate = reviewActiveMiles(summary, summary, detail, projection, false, minimum);
      act(() => root.render(<GarminSplitView run={run} projection={{ ...projection, splitHeartRate }} loading={false}
        hrTarget={{ minBpm: null, maxBpm: 135 }} />));
      const row = element.querySelector("tbody tr")!;
      expect(row.textContent).not.toContain("150 bpm");
      if (minimum === 95) expect(row.textContent).toContain("92% covered");
      else expect(element.textContent).toContain("could not be verified");
      expect(row.textContent).not.toContain("over target");
    }
  } finally { close(); }
});
