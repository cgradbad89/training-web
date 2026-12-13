import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { User } from "firebase/auth";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GarminWorkoutControls } from "../GarminWorkoutControls";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mockUser = { getIdToken: async () => "fixture-token" } as User;
let host: HTMLDivElement;
let root: Root;
const buttons = () => Array.from(host.querySelectorAll("button")).map(button => button.textContent);
const button = (name: string) => Array.from(host.querySelectorAll("button")).find(item => item.textContent === name);

async function mount() {
  await act(async () => { root.render(<GarminWorkoutControls user={mockUser} oneShot />); });
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  Response.json({ state: "disabled" }),
  Response.json({ state: "disconnected" }),
  Response.json({ state: "partial", issue: "review" }),
  Response.json({ state: "failed" }),
  new Response(null, { status: 503 }),
])("has no actionable controls when the server is unavailable, uncertain or disabled", async reply => {
  const request = vi.fn(async () => reply);
  vi.stubGlobal("fetch", request);
  await mount();
  expect(buttons()).toEqual([]);
  expect(request).toHaveBeenCalledTimes(1);
});

it("permits one click only on an idle server and never auto-polls or retries an uncertain result", async () => {
  vi.useFakeTimers();
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ state: "idle" }))
    .mockResolvedValueOnce(Response.json({ state: "partial", issue: "review" }));
  vi.stubGlobal("fetch", request);
  await mount();
  expect(buttons()).toEqual(["Sync Now", "Refresh status"]);
  const sync = button("Sync Now")!;
  await act(async () => { sync.click(); sync.click(); });
  expect(request).toHaveBeenCalledTimes(2);
  const [url, opts] = request.mock.calls[1];
  expect(url).toBe("/api/garmin/workouts");
  expect(opts?.method).toBe("POST");
  expect(JSON.parse(String(opts?.body))).toEqual({ action: "sync", requestId: expect.any(String) });
  expect(buttons()).toEqual([]);
  await act(async () => { vi.advanceTimersByTime(60_000); });
  expect(request).toHaveBeenCalledTimes(2);
});

it("a manual status refresh cannot re-arm a spent one-shot command even if the status returns idle", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ state: "idle" }))
    .mockResolvedValueOnce(Response.json({ state: "running" }))
    .mockResolvedValueOnce(Response.json({ state: "idle" }));
  vi.stubGlobal("fetch", request);
  await mount();
  await act(async () => { button("Sync Now")!.click(); });
  expect(buttons()).toEqual(["Refresh status"]);
  expect(host.textContent).not.toContain("Use Pause");
  await act(async () => { button("Refresh status")!.click(); });
  expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "GET"]);
  expect(buttons()).toEqual(["Refresh status"]);
});
