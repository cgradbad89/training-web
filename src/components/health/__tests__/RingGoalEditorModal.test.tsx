// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { HealthGoalDoc } from "@/types/healthGoal";

const saveHealthGoals = vi.hoisted(() => vi.fn<(uid: string, goals: HealthGoalDoc) => Promise<void>>(async () => {}));
vi.mock("@/services/healthGoals", () => ({ saveHealthGoals }));
import { RingGoalEditorModal } from "../RingGoalEditorModal";

it("keeps the weekly intensity goal when a new version is saved", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const week = { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 };
  const goals: HealthGoalDoc[] = [{
    effectiveFrom: "2020-01-01", createdAt: 1, intensity_minutes_weekly: 150,
    metrics: { steps: week, exercise_mins: week, move_calories: week, stand_hours: week, sleep_total_hours: week },
  }];
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(
    <RingGoalEditorModal isOpen uid="synthetic" goals={goals} onClose={() => {}} onSaved={() => {}} />,
  ));
  const save = [...host.querySelectorAll("button")].at(-1)!;
  await act(async () => save.click());
  expect(saveHealthGoals).toHaveBeenCalledWith("synthetic", expect.objectContaining({ intensity_minutes_weekly: 150 }));
  await act(async () => root.unmount());
});
