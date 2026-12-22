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
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});
async function mount(enabled = true, historyUnavailable = false) {
  const host = document.createElement("div"),
    root = createRoot(host),
    refresh = vi.fn();
  await act(async () => root.render(<RoutineGarminControls historyUnavailable={historyUnavailable} enabled={enabled} user={user} refresh={refresh} />));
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
      choicesExpireAt: Date.now() + 60_000,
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
    await act(async()=>root.render(<RoutineGarminControls historyUnavailable enabled user={user} refresh={vi.fn()}/>));
    expect(host.textContent).toContain("needs review");
    expect(host.textContent).toContain("Pause");
    expect(host.textContent).toContain("Check status");
    expect(host.textContent).not.toContain("Sync Now");
    await act(async()=>root.unmount());
  }
  expect(send.mock.calls.map(c=>c[1])).toEqual(["status","status"]);
});

const pendingChoices = () => ({
  state: "choose",
  fence: 2,
  choicesExpireAt: Date.now() + 30_000,
  choices: [
    { choiceRef: "earlier", startUtc: "2026-01-10T15:51:04Z" },
    { choiceRef: "intended", startUtc: "2026-01-10T16:13:04Z" },
  ],
});

it("restores both choices when history verification replaces Settings and submits only the clicked option", async () => {
  const pending = pendingChoices();
  send.mockResolvedValueOnce({ state: "idle" }).mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(pending).mockResolvedValueOnce({ selectionRef: "chosen" })
    .mockResolvedValueOnce({ state: "pending" });
  const full = await mount();
  await full.click("Sync Now");
  expect(full.host.textContent).toContain("11:13:04");
  await full.close();

  const fallback = await mount(true, true);
  expect(fallback.host.textContent).toContain("Choose one");
  expect(fallback.host.textContent).toContain("10:51:04");
  expect(fallback.host.textContent).toContain("11:13:04");
  expect(fallback.host.textContent).not.toContain("Sync Now");
  expect(send.mock.calls.map(c => c[1])).toEqual(["status", "discover", "status"]);
  await fallback.click("11:13:04");
  expect(send.mock.calls.slice(3).map(c => [c[1], c[2]])).toEqual([
    ["select", { choiceRef: "intended" }], ["", { selectionRef: "chosen" }],
  ]);
  expect(fallback.refresh).not.toHaveBeenCalled();
  await fallback.close();
});

it("rechecks a pending search on remount and refresh without auto-selecting even one returned choice", async () => {
  const pending = pendingChoices();
  send.mockResolvedValueOnce({ state: "pending" }).mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ ...pending, choices: pending.choices.slice(1) });
  const fallback = await mount(true, true);
  await fallback.click("Check status");
  expect(fallback.host.textContent).toContain("11:13:04");
  await fallback.close();
  const full = await mount();
  expect(full.host.textContent).toContain("11:13:04");
  expect(full.host.textContent).not.toContain("10:51:04");
  expect(send.mock.calls.map(c => c[1])).toEqual(["status", "status", "status"]);
  await full.close();
});

it("expires the original options during verification without extending them on refresh", async () => {
  vi.useFakeTimers();
  send.mockResolvedValue(pendingChoices());
  const fallback = await mount(true, true);
  await act(async () => vi.advanceTimersByTimeAsync(29_999));
  await fallback.click("Check status");
  expect(fallback.host.textContent).toContain("11:13:04");
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(fallback.host.textContent).toContain("Selection expired");
  expect(fallback.host.textContent).not.toContain("Garmin ·");
  expect(fallback.host.textContent).not.toContain("Sync Now");
  expect(send.mock.calls.map(c => c[1])).toEqual(["status", "status"]);
  await fallback.close();
});

it("refuses a stale click even if the browser delayed the expiry timer", async () => {
  vi.useFakeTimers();
  const pending = pendingChoices();
  send.mockResolvedValue(pending);
  const view = await mount(true, true);
  vi.setSystemTime(pending.choicesExpireAt);
  await view.click("11:13:04");
  expect(view.host.textContent).toContain("Selection expired");
  expect(send).toHaveBeenCalledOnce();
  await view.close();
});

it("cannot start a search or submit an unconfirmed selection while history is withheld", async () => {
  send.mockResolvedValueOnce({ state: "idle" }).mockResolvedValueOnce(pendingChoices())
    .mockResolvedValueOnce({ state: "review" }).mockResolvedValueOnce({ state: "expired" });
  const view = await mount(true, true);
  expect(view.host.textContent).not.toContain("Sync Now");
  await view.click("Check status");
  await view.click("11:13:04");
  await view.click("Check status");
  expect(view.host.textContent).toContain("Selection expired");
  expect(send.mock.calls.map(c => c[1])).toEqual(["status", "status", "select", "status"]);
  await view.close();
});
