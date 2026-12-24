import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { restoreWorkout } from "@/services/workoutOverrides";
import type { HealthWorkout } from "@/types/healthWorkout";
import { ExcludedItemsModal } from "../ExcludedItemsModal";

vi.mock("@/services/workoutOverrides", () => ({ restoreWorkout: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UNCONFIRMED = "This change wasn't confirmed. Check your connection and try again.";
const items = ["Morning run", "Evening run"].map((displayType, index) => ({
  workoutId: `run-${index + 1}`, displayType, startDate: new Date(2026, 11, 20 + index),
  durationSeconds: 1800, distanceMiles: 3,
})) as HealthWorkout[];

describe("ExcludedItemsModal", () => {
  const onRestored = vi.fn();
  let host: HTMLDivElement;
  let root: Root;
  let logged: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    onRestored.mockReset();
    vi.mocked(restoreWorkout).mockReset();
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(
      <ExcludedItemsModal isOpen onClose={() => {}} excludedItems={items} userId="owner" onRestored={onRestored} />));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    logged.mockRestore();
  });

  const row = (title: string) =>
    [...host.querySelectorAll("p")].find((item) => item.textContent === title)!.parentElement!.parentElement!;
  const restore = (title: string) => row(title).querySelector("button")!;
  const alerts = (within: ParentNode) => [...within.querySelectorAll('[role="alert"]')].map((item) => item.textContent);

  it("shows a failed restore in its row and restores on retry", async () => {
    vi.mocked(restoreWorkout).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(null);
    await act(async () => restore("Morning run").click());
    expect(alerts(row("Morning run"))).toEqual([UNCONFIRMED]);
    expect(onRestored).not.toHaveBeenCalled();

    await act(async () => restore("Morning run").click());
    expect(vi.mocked(restoreWorkout).mock.calls).toEqual([["owner", "run-1"], ["owner", "run-1"]]);
    expect(onRestored).toHaveBeenCalledExactlyOnceWith("run-1", null);
    expect(alerts(host)).toEqual([]);
  });

  it("keeps the error with its own row and runs one restore at a time", async () => {
    let fail!: (cause: Error) => void;
    vi.mocked(restoreWorkout).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    await act(async () => restore("Evening run").click());
    expect(restore("Evening run").textContent).toBe("Restoring...");
    expect(restore("Morning run").textContent).toBe("Restore");
    await act(async () => restore("Morning run").click());
    expect(restoreWorkout).toHaveBeenCalledTimes(1);

    await act(async () => fail(new Error("offline")));
    expect(alerts(row("Evening run"))).toEqual([UNCONFIRMED]);
    expect(alerts(row("Morning run"))).toEqual([]);
  });
});
