import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { User } from "firebase/auth";
import { runningHistory } from "@/lib/garmin/__tests__/runningVo2Fixture";
import * as gates from "@/lib/garmin/runningVo2Gate";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { RunningVo2Evidence } from "../RunningVo2Evidence";
import { RunningVo2Provider } from "../RunningVo2Provider";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const uid = "fixture";
const user = { uid, emailVerified: true, email: TRAINING_WEB_OWNER_EMAIL,
  getIdToken: vi.fn(async () => "synthetic") } as unknown as User;
const current = () => true;
const body = { revision: 6, events: runningHistory(uid).events };
const fetchFeed = vi.fn<typeof fetch>();
let node: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(pathname = "/health", epoch = 1, owner = user) {
  await act(async () => {
    root.render(<RunningVo2Provider user={owner} epoch={epoch} pathname={pathname} isSessionCurrent={current}>
      <RunningVo2Evidence uid={owner.uid} epoch={epoch} end="2028-03-13"
        isSessionCurrent={current} inInsights={pathname === "/personal-insights"} />
    </RunningVo2Provider>);
  });
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2028, 2, 13, 12));
  node = document.createElement("div");
  root = createRoot(node);
  fetchFeed.mockReset().mockImplementation(async () => Response.json(body));
  vi.stubGlobal("fetch", fetchFeed);
  vi.mocked(user.getIdToken).mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("never reads on a disabled, unrelated or unauthorized mount", async () => {
  await render();
  expect(node.textContent).toBe("");
  await render("/personal-insights");
  expect(node.textContent).toContain("aren’t connected");
  vi.spyOn(gates, "runningVo2ReadEnabled").mockReturnValue(true);
  await render("/annual-insights");
  await render("/health", 2, { ...user, emailVerified: false } as User);
  expect(fetchFeed).not.toHaveBeenCalled();
  expect(user.getIdToken).not.toHaveBeenCalled();
});

it("mounts the dated feed once, shares both surfaces, drops it on disable and reads afresh on restore", async () => {
  const gate = vi.spyOn(gates, "runningVo2ReadEnabled").mockReturnValue(true);
  await render();
  expect(node.textContent).toContain("46.72 mL/kg/min");
  expect(node.textContent).toContain("2028-03-12");
  expect(node.textContent).toContain("Freshness not assessed");
  expect(node.querySelectorAll("li")).toHaveLength(2);
  expect(node.textContent).not.toContain("57 mL/kg/min");
  await render("/personal-insights");
  expect(node.textContent).toContain("Rounded estimate");
  expect(fetchFeed).toHaveBeenCalledOnce();
  expect(fetchFeed).toHaveBeenCalledWith("/api/garmin/running-vo2", expect.objectContaining({
    redirect: "error", credentials: "omit", cache: "no-store" }));
  gate.mockReturnValue(false);
  await render();
  expect(node.textContent).toBe("");
  gate.mockReturnValue(true);
  await render();
  expect(node.textContent).toContain("46.72 mL/kg/min");
  expect(fetchFeed).toHaveBeenCalledTimes(2);
  await render("/health", 1, { ...user, emailVerified: false } as User);
  expect(node.textContent).toBe("");
  expect(fetchFeed).toHaveBeenCalledTimes(2);
});

it("does not revive a response from an earlier session of the same owner", async () => {
  vi.spyOn(gates, "runningVo2ReadEnabled").mockReturnValue(true);
  let release!: (r: Response) => void;
  fetchFeed.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await render();
  expect(node.textContent).toContain("Loading");
  fetchFeed.mockResolvedValueOnce(Response.json({ revision: 0, events: [] }));
  await render("/health", 2);
  expect(fetchFeed.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => release(Response.json(body)));
  expect(node.textContent).toContain("No qualified");
  expect(node.textContent).not.toContain("46.72");
});

it.each([() => Response.json({ ...body, extra: true }), () => Response.json({ ...body, revision: -1 }),
  () => Response.json({ ...body, events: [{ ...body.events[0], sport: "CYCLING" }] }),
  () => Response.json({ ...body, events: [body.events[0], body.events[0]] }),
  () => Response.json({}, { status: 503 })])("fails closed on an untrusted response %#", async response => {
  vi.spyOn(gates, "runningVo2ReadEnabled").mockReturnValue(true);
  fetchFeed.mockResolvedValueOnce(response());
  await render();
  expect(node.textContent).toContain("could not load");
  expect(node.textContent).not.toContain("mL/kg/min");
});

it("expires a visible snapshot, then explicitly reloads the now withdrawn series without polling", async () => {
  vi.spyOn(gates, "runningVo2ReadEnabled").mockReturnValue(true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2028, 2, 13, 12));
  await render();
  expect(node.textContent).toContain("46.72");
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(node.textContent).not.toContain("46.72");
  expect(node.querySelector('[role="status"]')?.textContent).toContain("expired");
  expect(fetchFeed).toHaveBeenCalledOnce();
  fetchFeed.mockResolvedValueOnce(Response.json({ revision: 7, events: [] }));
  await act(async () => node.querySelector("button")!.click());
  expect(node.textContent).toContain("No qualified");
  expect(fetchFeed).toHaveBeenCalledTimes(2);
});

it("clears a loaded tab before page caching and never revives it on pageshow", async () => {
  vi.spyOn(gates, "runningVo2ReadEnabled").mockReturnValue(true);
  await render();
  expect(node.textContent).toContain("46.72");
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  expect(node.querySelector("ol")).toBeNull();
  act(() => { window.dispatchEvent(new Event("pageshow")); });
  expect(node.textContent).not.toContain("46.72");
  expect(fetchFeed).toHaveBeenCalledOnce();
});

it("discards a response arriving after session retirement", async () => {
  vi.spyOn(gates, "runningVo2ReadEnabled").mockReturnValue(true);
  let release!: (r: Response) => void;
  fetchFeed.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await render();
  act(() => { document.dispatchEvent(new Event("freeze")); });
  await act(async () => release(Response.json(body)));
  expect(node.textContent).not.toContain("46.72");
  expect(fetchFeed.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

it("accepts a bounded permanent revision beyond 90 with visible history scope", async () => {
  vi.spyOn(gates, "runningVo2ReadEnabled").mockReturnValue(true);
  fetchFeed.mockResolvedValueOnce(Response.json({ ...body, revision: 132, truncated: true }));
  await render();
  expect(node.textContent).toContain("46.72 mL/kg/min");
  expect(node.textContent).toContain("Recent Garmin history only");
});

it("keeps the pilot size guard and rejects malformed permanent metadata", async () => {
  vi.spyOn(gates, "runningVo2ReadEnabled").mockReturnValue(true);
  fetchFeed.mockResolvedValueOnce(Response.json({ ...body, revision: 132 }));
  await render();
  expect(node.textContent).toContain("could not load");
  fetchFeed.mockResolvedValueOnce(Response.json({ ...body, revision: 132, truncated: "no" }));
  await render("/health", 2);
  expect(node.textContent).toContain("could not load");
});
