import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { User } from "firebase/auth";
import { it, expect, vi, afterEach } from "vitest";
import { RoutineGarminControls } from "../RoutineGarminControls";
const send = vi.hoisted(() => vi.fn());
vi.mock("@/services/routineRuns", () => ({
  routinePost: send,
  invalidateRoutineRuns: vi.fn(),
  incompleteRuns: () => false,
}));
vi.mock("next/link", () => ({ default: "a" }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const user = { uid: "fixture" } as User;
afterEach(() => vi.resetAllMocks());
async function mount(enabled = true) {
  const host = document.createElement("div"),
    root = createRoot(host),
    refresh = vi.fn();
  await act(async () => root.render(<RoutineGarminControls enabled={enabled} user={user} refresh={refresh} />));
  return {
    host,
    refresh,
    close: () => act(async () => root.unmount()),
    click: (label: string) =>
      act(async () => {
        const button = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes(label))!;
        button.click();
        button.click();
      }),
  };
}
it("keeps disabled Settings inert", async () => {
  const view = await mount(false);
  expect(view.host.querySelector('[role="status"]')?.textContent).toContain("disabled");
  expect(send).not.toHaveBeenCalled();
  await view.close();
});
it("offers a choice, never resends pending work and links only after qualified status", async () => {
  send
    .mockResolvedValueOnce({ state: "idle", fence: 0 })
    .mockResolvedValueOnce({
      state: "choose",
      choices: [
        { choiceRef: "one", startUtc: "2026-01-10T16:00:00Z" },
        { choiceRef: "two", startUtc: "2026-01-10T20:00:00Z" },
      ],
    })
    .mockResolvedValueOnce({ selectionRef: "selected" })
    .mockResolvedValueOnce({ state: "pending", fence: 1 })
    .mockResolvedValueOnce({ state: "completed", workoutId: "230b44e4-1fbc-4785-9603-85ae0df3b500" });
  const v = await mount();
  await v.click("Sync Now");
  expect(v.host.textContent).toContain("Choose one");
  await v.click("Garmin ·");
  expect(v.host.querySelector("a")).toBeNull();
  expect(v.host.textContent).not.toContain("Sync Now");
  await v.click("Check status");
  expect(send.mock.calls.map((c) => c[1])).toEqual(["status", "discover", "select", "", "status"]);
  expect(send.mock.calls[2][2]).toEqual({ choiceRef: "one" });
  expect(v.refresh).toHaveBeenCalledOnce();
  expect(v.host.querySelector("a")?.getAttribute("href")).toContain("/runs/");
  await v.close();
});
it("uses the current fence for Pause and denies automatic restart after errors", async () => {
  send
    .mockResolvedValueOnce({ state: "pending", fence: 0 })
    .mockResolvedValueOnce({ state: "pending", fence: 1 })
    .mockResolvedValueOnce({ state: "paused", fence: 2 })
    .mockRejectedValueOnce(Error());
  const v = await mount();
  await v.click("Pause");
  expect(send.mock.calls[2][2]).toEqual({ fence: 1 });
  expect(v.host.textContent).toContain("paused");
  await v.click("Check status");
  expect(v.host.textContent).toContain("unavailable");
  expect(v.host.textContent).not.toContain("Sync Now");
  await v.close();
});

it("keeps review and Pause reachable without history, including on remount",async()=>{
  send.mockResolvedValue({state:"review",fence:3});
  for(let i=0;i<2;i++){
    const host=document.createElement("div"), root=createRoot(host);
    await act(async()=>root.render(<RoutineGarminControls statusOnly enabled user={user} refresh={vi.fn()}/>));
    expect(host.textContent).toContain("needs review");
    expect(host.textContent).toContain("Pause");
    expect(host.textContent).toContain("Check status");
    expect(host.textContent).not.toContain("Sync Now");
    await act(async()=>root.unmount());
  }
  expect(send.mock.calls.map(c=>c[1])).toEqual(["status","status"]);
});
