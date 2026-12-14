import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import AppLayout from "../layout";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ pathname: "/dashboard" }));

vi.mock("@/contexts/ShoeDataContext", () => ({
  ShoeDataProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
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
vi.mock("@/components/layout/MobileTabBar", () => ({
  MobileTabBar: () => <div data-testid="mobile-tabs" />,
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
