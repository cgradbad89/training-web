import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { runningHistory } from "@/lib/garmin/__tests__/runningVo2Fixture";
import { RunningVo2Context, RunningVo2Evidence } from "../RunningVo2Evidence";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const uid = "fixture";
const scope = { uid, epoch: 1, end: "2020-03-13", isSessionCurrent: () => true };
const ready = { uid, epoch: 1, state: "ready", history: runningHistory(uid), staleAfterDays: null } as const;

it.each([
  [null, "aren’t connected"],
  [{ uid, epoch: 1, state: "loading" }, "Loading Garmin"],
  [{ uid, epoch: 1, state: "failed" }, "could not load"],
  [{ uid, epoch: 1, state: "unsupported" }, "did not confirm"],
  [{ ...ready, history: { uid, events: [] } }, "No qualified"],
  [{ ...ready, uid: "elsewhere" }, "could not be verified"],
  [{ ...ready, history: runningHistory("another-owner") }, "could not be verified"],
  [{ ...ready, epoch: 0 }, "could not be verified"],
] as const)("withholds measurements for unavailable or retired inputs %#", (source, message) => {
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() => root.render(<RunningVo2Context.Provider value={source}>
      <RunningVo2Evidence {...scope} inInsights />
    </RunningVo2Context.Provider>));
    expect(host.querySelector('[role="status"]')?.textContent).toContain(message);
    expect(host.textContent).not.toContain("mL/kg/min");
    expect(host.querySelector("details")).toBeNull();
  } finally { act(() => root.unmount()); }
});
