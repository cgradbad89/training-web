import { act, type AnchorHTMLAttributes, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import AppLayout from "@/app/(app)/layout";
import Annual from "@/app/(app)/annual-insights/page";
import Dashboard from "@/app/(app)/dashboard/page";
import Health from "@/app/(app)/health/page";
import Routes from "@/app/(app)/routes/page";
import Runs from "@/app/(app)/runs/page";
import RunDetail from "@/app/(app)/runs/[id]/page";
import PlanInsights from "@/app/(app)/plan-insights/page";
import Settings from "@/app/(app)/settings/page";
import Workouts from "@/app/(app)/workouts/page";
import Coach from "@/app/(app)/coach/page";
import { AuthProvider, FixtureSignIn } from "./src/fixture/auth";
import { db, doc, fixtureWriteAttempts, getDoc } from "./src/fixture/firestore";
import { appleRunIds, fixtureUid } from "./src/fixture/records";

const navigation = vi.hoisted(() => ({ move: (() => {}) as (path: string) => void, back: () => {} }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useSearchParams: () => new URLSearchParams(location.search),
  useParams: () => ({ id: location.pathname.split("/").at(-1) }),
  useRouter: () => ({ push: navigation.move, replace: navigation.move, back: navigation.back }),
}));
vi.mock("next/link", () => ({
  default: ({ href, onClick, onNavigate, ...attrs }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: () => void; scroll?: boolean; prefetch?: boolean;
  }) => {
    const { scroll, prefetch, ...anchor } = attrs;
    void scroll;
    void prefetch;
    return <a {...anchor} href={href} onClick={(event) => {
      event.preventDefault();
      onClick?.(event);
      onNavigate?.();
      if (href) navigation.move(href);
    }} />;
  },
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("firebase/firestore", () => import("./src/fixture/firestore"));
vi.mock("firebase/auth", () => import("./src/fixture/auth"));
vi.mock("@/lib/firebase", () => import("./src/fixture/firestore"));
vi.mock("@/contexts/AuthContext", () => import("./src/fixture/auth"));
vi.mock("@/components/layout/HubBanner", () => import("./src/fixture/auth"));
vi.mock("@/components/AutoMatchRunner", () => import("./src/fixture/denied"));
vi.mock("@/components/PRComputerRunner", () => import("./src/fixture/denied"));
vi.mock("@/components/WeatherBackfillRunner", () => import("./src/fixture/denied"));
vi.mock("@/lib/weather", () => import("./src/fixture/denied"));
vi.mock("@/hooks/useEnrichTrainingLoads", () => import("./src/fixture/denied"));
vi.mock("@/components/RunMap", () => import("./src/fixture/denied"));
vi.mock("@/components/RouteDrawModal", () => import("./src/fixture/denied"));
vi.mock("@/components/CreatedRouteDetailModal", () => import("./src/fixture/denied"));
vi.mock("@/components/StaticRouteMap", () => import("./src/fixture/denied"));
vi.mock("@/components/CreatedRouteCanvas", () => import("./src/fixture/denied"));

const pages: Record<string, () => ReactNode> = {
  "/plan-insights": PlanInsights, "/dashboard": Dashboard, "/runs": Runs, "/workouts": Workouts, "/health": Health,
  "/routes": Routes, "/annual-insights": Annual, "/settings": Settings, "/coach": Coach,
};

it.each([1365, 390])("renders fixture entry points at %i px with exact Back and no service transport", async (width) => {
  vi.stubGlobal("innerWidth", width);
  const rootNode = document.createElement("div");
  document.body.append(rootNode);
  const root = createRoot(rootNode);
  const previous: string[] = [];
  const fetch = vi.fn(() => Promise.reject(new Error("Unexpected outgoing request")));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  function render() {
    const Page = pages[location.pathname] ?? RunDetail;
    root.render(<AuthProvider>{location.pathname === "/login" ? <FixtureSignIn /> : <AppLayout><Page /></AppLayout>}</AuthProvider>);
  }

  navigation.move = (path: string) => {
    const current = location.pathname + location.search;
    if (current !== path) {
      previous.push(current);
      history.pushState({ ...history.state, __NA: true }, "", path);
      render();
    }
  };
  navigation.back = () => navigation.move(previous.pop() ?? "/dashboard");

  async function visit(path: string) { await act(async () => navigation.move(path)); }
  async function click(selector: string, label?: string) {
    const element = [...rootNode.querySelectorAll<HTMLElement>(selector)]
      .find((node) => !label || node.textContent?.trim() === label);
    expect(element, `${selector} ${label ?? ""}`).toBeDefined();
    await act(async () => element?.click());
  }

  try {
    document.cookie = "TW_FIXTURE_PREVIEW=1; path=/";
    await visit("/dashboard?fixture=1");
    expect(location.pathname).toBe("/login");
    await click("button", "Start synthetic session");
    expect(location.pathname).toBe("/dashboard");
    expect(rootNode.textContent).toContain("Fixture strength session");
    const runLink = `a[href^="/runs/${appleRunIds[0]}"]`;
    expect(rootNode.querySelector(runLink)).toBeTruthy();
    expect(rootNode.querySelector(`a[href^="/runs/${appleRunIds[1]}"]`)).toBeNull();
    await click(runLink);
    expect(location.pathname).toBe(`/runs/${appleRunIds[0]}`);
    expect(rootNode.textContent).toContain("Apple Watch");
    expect(rootNode.textContent).toContain("4.00");
    await click('[role="tab"]', "Performance");
    const heartRateZones = () => rootNode.querySelector('[aria-label="Heart Rate Zones"]');
    expect(heartRateZones()?.textContent).toContain("% of HR reserve");
    expect(heartRateZones()?.textContent).not.toContain("unavailable");
    expect(heartRateZones()?.textContent).toContain("20%");
    await act(async () => navigation.back());
    expect(location.pathname).toBe("/dashboard");
    expect(rootNode.querySelector(runLink)).toBeTruthy();
    await visit(`/runs/${appleRunIds[1]}`);
    await click('[role="tab"]', "Performance");
    expect(heartRateZones()?.textContent).toContain("Time in heart-rate zones is unavailable");
    await visit("/dashboard");

    await click('a[data-activity-return="week-runs"]');
    expect(location.pathname).toBe("/runs");
    expect(new URLSearchParams(location.search).has("week")).toBe(true);
    expect(rootNode.querySelector(runLink)).toBeTruthy();
    expect(rootNode.querySelector(`a[href^="/runs/${appleRunIds[1]}"]`)).toBeNull();
    await visit("/dashboard");
    await click('a[data-activity-return="week-workouts"]');
    expect(location.pathname).toBe("/workouts");
    expect(rootNode.textContent).toContain("Fixture strength session");
    await visit("/plan-insights");
    expect(rootNode.textContent).toContain("Plan Insights");
    expect(rootNode.textContent).toContain("Fixture Harbor Half");
    expect(fixtureWriteAttempts()).toBe(0);
    await visit("/health?tab=recovery");
    expect(rootNode.textContent).toContain("Recovery");
    expect(rootNode.textContent).toContain("Sleep");
    await visit("/routes");
    expect(rootNode.textContent).toContain("Recorded");
    await visit("/annual-insights");
    expect(rootNode.textContent).toContain("Annual Insights");
    await visit("/settings?tab=integrations");
    expect(rootNode.textContent).toContain("Apple Health history");
    expect(rootNode.querySelector("#training-265-code")).toBeNull();
    await visit("/coach?q=Generated%20question");
    await click("button", "Ask");
    expect(rootNode.textContent).toContain("You must be signed in to use AI Coach.");
    expect(fetch).not.toHaveBeenCalled();
    expect(fixtureWriteAttempts()).toBe(0);
    await visit("/settings?tab=athlete-profile");
    await click("button", "Save Settings");
    expect(rootNode.textContent).toContain("Could not save settings.");
    expect(fixtureWriteAttempts()).toBe(1);
    expect((await getDoc(doc(db, "users", fixtureUid, "settings", "prefs"))).data()?.maxHeartRate).toBe(185);
    expect(fetch).not.toHaveBeenCalled();

    await click("button", "End synthetic session");
    await visit(`/runs/${appleRunIds[0]}?fixture=1`);
    expect(location.pathname).toBe("/login");
    expect(rootNode.textContent).not.toContain("Apple Watch");
  } finally {
    await act(async () => root.unmount());
    rootNode.remove();
    vi.unstubAllGlobals();
  }
}, 12000);
