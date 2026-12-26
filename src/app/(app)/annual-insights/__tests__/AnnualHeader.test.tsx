import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "synthetic-owner" } }) }));
vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    workouts: [],
    workoutsHistoryComplete: true,
    overrides: {},
    races: [],
    workoutsResolution: "success",
    overridesResolution: "success",
    racesResolution: "success",
    sourceHasLoaded: { workouts: true, overrides: true, races: true },
  }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ replace: () => {} }),
}));

import Page from "../page";

let root: Root, container: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 24, 11));
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

async function header(query: string) {
  window.history.replaceState(null, "", "/annual-insights" + query);
  await act(async () => root.render(<Page />));
  return [...container.querySelectorAll("span")].find((span) => span.textContent?.startsWith("Calendar ·"))?.textContent;
}

it("ends the current year's calendar line at today, with a matching day count", async () => {
  expect(await header("")).toBe("Calendar · 2026-01-01 to 2026-12-24 · 358 days");
});

it("keeps a past year's full calendar line", async () => {
  expect(await header("?year=2025")).toBe("Calendar · 2025-01-01 to 2025-12-31 · 365 days");
});

it("keeps a range that has not started yet", async () => {
  expect(await header("?year=2027&month=03")).toBe("Calendar · 2027-03-01 to 2027-03-31 · 31 days");
});
