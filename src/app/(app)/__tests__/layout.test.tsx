import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { usePlanNavigation } from "@/contexts/PlanNavigationContext";
import { PlanDiscardDialog } from "@/components/ui/redesign/PlanDiscardDialog";
import AppLayout from "../layout";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ pathname: "/dashboard", push: vi.fn() }));

vi.mock("@/contexts/ShoeDataContext", () => ({
  ShoeDataProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
  useRouter: () => ({ push: h.push }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, onNavigate, "aria-current": current }: {
    children: React.ReactNode; href: string; onNavigate: (event: { preventDefault: () => void }) => void;
    "aria-current"?: "page" | "location";
  }) => (
    <a href={href} aria-current={current} onClick={event => {
      event.preventDefault();
      const preventDefault = vi.fn();
      onNavigate({ preventDefault });
      if (!preventDefault.mock.calls.length) h.push(href);
    }}>{children}</a>
  ),
}));

vi.mock("@/components/layout/AuthGuard", () => ({
  AuthGuard: ({
    children,
  }: {
    children:
      | React.ReactNode
      | ((auth: { user: { uid: string }; loading: false }) => React.ReactNode);
  }) => (
    <>
      {typeof children === "function"
        ? children({ user: { uid: "resolved-uid" }, loading: false })
        : children}
    </>
  ),
}));
vi.mock("@/components/layout/HubBanner", () => ({
  HubBanner: () => <div data-testid="hub-banner" />,
}));
// Retired with the manual Performance Analysis workflow: the shell must not mount the legacy provider
// (it would otherwise keep a dormant saved-analysis owner and freshness computation alive on every route).
vi.mock("@/contexts/PerformanceEvidenceContext", () => ({
  PerformanceEvidenceProvider: () => { throw new Error("The retired PerformanceEvidenceProvider must not be mounted by the app shell"); },
}));
vi.mock("@/contexts/AppDataContext", () => ({
  AppDataProvider: ({ children, uid, trainingActive }: { children: React.ReactNode; uid: string; trainingActive: boolean }) => (
    <div data-testid="app-data-provider" data-uid={uid} data-active={String(trainingActive)}>{children}</div>
  ),
}));
vi.mock("@/components/AutoMatchRunner", () => ({
  default: () => <div data-testid="auto-match-runner" />,
}));
vi.mock("@/components/PRComputerRunner", () => ({
  default: () => <div data-testid="pr-computer-runner" />,
}));
vi.mock("@/components/WeatherBackfillRunner", () => ({
  default: () => <div data-testid="weather-backfill-runner" />,
}));

describe("authenticated app layout training-data scope", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderAt(pathname: string) {
    h.pathname = pathname;
    act(() => {
      root.render(
        <AppLayout>
          <div data-testid="page-content" />
        </AppLayout>
      );
    });
  }

  it("gates shell links before leaving a plan, blocking pending saves and navigating once on discard", () => {
    h.pathname = "/plans";
    h.push.mockClear();
    const historyPush = window.history.pushState;
    function Draft({ saving }: { saving: boolean }) {
      const guard = usePlanNavigation(true, saving);
      return guard.showNavWarning && <>
        <button id="stay" onClick={guard.cancelNav}>Cancel</button>
        <button id="leave" onClick={guard.confirmNav}>Discard</button>
      </>;
    }
    const render = (saving: boolean) => act(() => {
      root.render(<AppLayout><Draft saving={saving} /></AppLayout>);
    });
    const click = (selector: string) => act(() => container.querySelector<HTMLElement>(selector)!.click());
    render(true);
    click('a[href="/workouts"]');
    expect(container.querySelector("#stay")).toBeNull();
    render(false);
    click('a[href="/plans"]');
    expect(container.querySelector("#stay")).toBeNull();
    click('a[href="/workouts"]');
    click("#stay");
    expect(h.push).not.toHaveBeenCalled();
    click('a[href="/settings?tab=athlete-profile"]');
    expect(h.push).not.toHaveBeenCalled();
    click("#leave");
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/settings?tab=athlete-profile");
    expect(window.history.pushState).toBe(historyPush);
  });

  it("restores More on repeated cancellation of a guarded secondary destination", () => {
    h.pathname = "/plans";
    h.push.mockClear();
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => (
      Object.assign(new EventTarget(), { media: query, matches: false }) as MediaQueryList
    ));
    function Draft() {
      const guard = usePlanNavigation(true, false);
      return <PlanDiscardDialog isOpen={guard.showNavWarning} title="Discard draft?"
        message="Unsaved edits" confirmLabel="Leave" onCancel={guard.cancelNav} onConfirm={guard.confirmNav} />;
    }
    act(() => root.render(<AppLayout><Draft /></AppLayout>));
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    for (const escape of [true, false]) {
      act(() => trigger.click());
      const link = container.querySelector<HTMLAnchorElement>('dialog a[href="/annual-insights"]')!;
      act(() => { link.focus(); link.click(); });
      const discard = container.querySelector<HTMLDialogElement>('dialog[aria-label="Discard draft?"]')!;
      expect(discard.open).toBe(true);
      act(() => {
        if (escape) discard.dispatchEvent(new Event("cancel", { cancelable: true }));
        else discard.querySelector("button")!.click();
      });
      expect(document.activeElement).toBe(trigger);
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(h.push).not.toHaveBeenCalled();
    }
    media.mockRestore();
  });

  it("makes the plan leave confirmation reachable after selecting a More destination", () => {
    h.pathname = "/plans";
    h.push.mockClear();
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => (
      Object.assign(new EventTarget(), { media: query, matches: false }) as MediaQueryList
    ));
    function Draft() {
      const guard = usePlanNavigation(true, false);
      return guard.showNavWarning && <button id="discard" onClick={guard.confirmNav}>Discard</button>;
    }
    act(() => root.render(<AppLayout><Draft /></AppLayout>));
    const click = (selector: string) => act(() => container.querySelector<HTMLElement>(selector)!.click());
    click('button[aria-haspopup="dialog"]');
    const dialog = container.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    click('dialog a[href="/health"]');
    expect(dialog.open).toBe(false);
    expect(h.push).not.toHaveBeenCalled();
    click("#discard");
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/health");
    media.mockRestore();
  });

  it("keeps a dormant data owner and no runners on /health", () => {
    renderAt("/health");

    expect(container.querySelector('[data-testid="page-content"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="app-data-provider"]')?.getAttribute("data-active")).toBe("false");
    expect(container.querySelector('[data-testid="auto-match-runner"]')).toBeNull();
    expect(container.querySelector('[data-testid="pr-computer-runner"]')).toBeNull();
    expect(container.querySelector('[data-testid="weather-backfill-runner"]')).toBeNull();
  });

  it("also excludes descendant Health routes", () => {
    renderAt("/health/trends");

    expect(container.querySelector('[data-testid="app-data-provider"]')?.getAttribute("data-active")).toBe("false");
    expect(container.querySelector('[data-testid="auto-match-runner"]')).toBeNull();
    expect(container.querySelector('[data-testid="pr-computer-runner"]')).toBeNull();
  });

  it("loads shared records on Annual Insights without starting the background writers", () => {
    renderAt("/annual-insights");

    expect(container.querySelector('[data-testid="app-data-provider"]')?.getAttribute("data-active")).toBe("true");
    expect(container.querySelector('[data-testid="auto-match-runner"]')).toBeNull();
    expect(container.querySelector('[data-testid="pr-computer-runner"]')).toBeNull();
    expect(container.querySelector('[data-testid="weather-backfill-runner"]')).toBeNull();
    expect(container.querySelector('nav a[href="/annual-insights"]')?.textContent).toBe("Annual Insights");
  });

  it("keeps the provider and both runners on Dashboard", () => {
    renderAt("/dashboard");

    expect(container.querySelector('[data-testid="app-data-provider"]')).toBeTruthy();
    expect(
      container.querySelector('[data-testid="app-data-provider"]')?.getAttribute("data-uid")
    ).toBe("resolved-uid");
    expect(container.querySelector('[data-testid="auto-match-runner"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="pr-computer-runner"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="weather-backfill-runner"]')).toBeTruthy();
  });

  it("keeps the provider and both runners on Workouts", () => {
    renderAt("/workouts");

    expect(container.querySelector('[data-testid="app-data-provider"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="auto-match-runner"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="pr-computer-runner"]')).toBeTruthy();
  });
});
