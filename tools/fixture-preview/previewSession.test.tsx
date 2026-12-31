import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import configure from "../../next.config";
import { AuthProvider, HubBanner, useAuthContext } from "./src/fixture/preview-session";
import { appleRunIds, fixtureUid } from "./src/fixture/records";
import { db, doc, getDoc, fixtureWriteAttempts, stopRecords } from "./src/fixture/firestore";

vi.mock("@/utils/routeCache", () => ({ setRouteCacheSession: vi.fn() }));

const sessionKey = "training:synthetic-session";
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("VERCEL_TARGET_ENV", "preview");
  vi.stubEnv("TW_BUILD_DEPLOYMENT", "preview");
});
afterEach(() => {
  stopRecords();
  sessionStorage.removeItem(sessionKey);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("selects inert implementations only for an unambiguous Preview build", () => {
  const aliases = configure(PHASE_PRODUCTION_BUILD).turbopack?.resolveAlias;
  for (const name of ["@/contexts/AuthContext", "@/components/layout/HubBanner", "@/lib/auth",
    "@/lib/firebase", "firebase/auth", "firebase/firestore", "@/components/AutoMatchRunner",
    "@/components/PRComputerRunner", "@/components/WeatherBackfillRunner",
    "@/hooks/useEnrichTrainingLoads", "@/components/RunMap", "@/lib/weather",
    "@/hooks/useClientPerformanceMark", "@/utils/clientPerformanceStore"]) {
    expect(aliases?.[name]).toMatch(/tools\/fixture-preview\/src\/fixture\//);
  }
  vi.stubEnv("VERCEL_ENV", "production");
  expect(configure(PHASE_PRODUCTION_BUILD).env?.TW_BUILD_DEPLOYMENT).toBe("closed");
  vi.stubEnv("VERCEL_TARGET_ENV", "production");
  vi.stubEnv("VERCEL_GIT_COMMIT_REF", "main");
  // Even a stale external TW_BUILD_DEPLOYMENT=preview cannot select fixtures.
  const live = configure(PHASE_PRODUCTION_BUILD);
  expect(live.env?.TW_BUILD_DEPLOYMENT).toBe("production");
  expect(live.turbopack?.resolveAlias).toBeUndefined();
});

it.each(["production", "local", "closed", undefined])("refuses fixture state in %s", mode => {
  sessionStorage.setItem(sessionKey, "open");
  vi.stubEnv("TW_BUILD_DEPLOYMENT", mode);
  expect(AuthProvider({ children: "private" })).toBeNull();
});

it("requires opt-in, resumes on refresh and revokes the session without credentials or writes", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const container = document.createElement("div");
  const ref = doc(db, "users", fixtureUid, "healthWorkouts", appleRunIds[0]);
  const attempt = vi.fn();
  function Probe() {
    const { user } = useAuthContext();
    return <><HubBanner />{user?.displayName}
      <button data-probe onClick={() => attempt(user?.getIdToken())}>Test token</button>
    </>;
  }
  const root = createRoot(container);
  const mount = (key: number) => act(async () => {
    root.render(<AuthProvider key={key}><Probe /></AuthProvider>);
  });
  try {
    await mount(0);
    expect(container.textContent).toContain("Start synthetic session");
    await expect(getDoc(ref)).rejects.toThrow();
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toContain("Synthetic preview · Read only");
    expect(container.textContent).toContain("Generated reviewer");
    container.querySelector<HTMLButtonElement>("[data-probe]")!.click();
    await expect(attempt.mock.calls[0][0]).rejects.toThrow();
    expect((await getDoc(ref)).data()?.distanceMiles).toBe(4);
    expect(fixtureWriteAttempts()).toBe(0);
    await mount(1);
    expect(container.textContent).toContain("End preview");
    await act(async () => container.querySelector("button")!.click());
    await expect(getDoc(ref)).rejects.toThrow();
    await mount(2);
    expect(container.textContent).toContain("Start synthetic session");
    expect(request).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); }
});

it("restricts Preview page transport, blocks image proxying and does not accept writes", () => {
  const request = (path: string, method = "GET") =>
    proxy(new NextRequest("https://preview.invalid" + path, { method }));
  for (const path of ["/dashboard", "/runs/fixture-apple-river-a", "/plan-insights", "/settings"]) {
    const response = request(path);
    expect(response.status).toBe(200);
    const policy = response.headers.get("content-security-policy");
    for (const rule of ["default-src 'none'", "connect-src 'self'", "worker-src 'none'", "form-action 'none'"]) {
      expect(policy).toContain(rule);
    }
    expect(request(path, "POST").status).toBe(404);
  }
  expect(request("/_next/image?url=https://example.invalid").status).toBe(404);
  expect(request("/login").headers.get("location")).toBe("https://preview.invalid/dashboard");
});
