import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Race } from "@/types/race";
import type { HealthWorkout } from "@/types/healthWorkout";
import { confirmedRaceFixture, correctRaceFixture } from "@/utils/__tests__/fixtures/raceConfirmationFixture";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  races: [] as Race[],
  racesLoading: false,
  workouts: [] as HealthWorkout[],
  plans: [{ id: "p1", name: "Half Plan", planType: "running" }],
  patchRaces: vi.fn(),
  createRace: vi.fn(),
  updateRace: vi.fn(),
  deleteRace: vi.fn(),
  setActiveRace: vi.fn(),
  associateRunWithRace: vi.fn(),
  disassociateRunFromRace: vi.fn(),
  saveRaceConfirmation: vi.fn(),
  user: { uid: "u1" } as { uid: string; email?: string | null; emailVerified?: boolean },
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: h.user, sessionEpoch: 1, isSessionCurrent: () => true }),
}));

vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    races: h.races,
    workouts: h.workouts,
    plans: h.plans,
    racesLoading: h.racesLoading,
    workoutsLoading: false,
    plansLoading: false,
    patchRaces: h.patchRaces,
    overrides: {}, overridesLoading: false, overridesResolution: "success",
  }),
}));

vi.mock("@/services/raceConfirmations", () => ({ saveRaceConfirmation: h.saveRaceConfirmation }));

vi.mock("@/services/races", () => ({
  createRace: h.createRace,
  updateRace: h.updateRace,
  deleteRace: h.deleteRace,
  setActiveRace: h.setActiveRace,
  associateRunWithRace: h.associateRunWithRace,
  disassociateRunFromRace: h.disassociateRunFromRace,
}));

import RacesPage from "../page";

const baseRace = (overrides: Partial<Race> = {}): Race => ({
  id: "r1",
  name: "Autumn Half",
  raceDate: "2026-08-29",
  raceDistance: "halfMarathon",
  isActive: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const run: HealthWorkout = {
  workoutId: "w1",
  displayType: "Outdoor Run",
  activityType: "running",
  isRunLike: true,
  startDate: new Date(2026, 7, 29, 23, 30),
  distanceMiles: 13.1,
  durationSeconds: 7200,
  avgPaceSecPerMile: 550,
} as HealthWorkout;

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function clickContaining(text: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.includes(text)
  );
  expect(button, `button containing ${text}`).toBeTruthy();
  act(() => button!.click());
}

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container);
    root.render(<RacesPage />);
  });
  await flush();
}

beforeEach(() => {
  window.history.replaceState(null, "", "/races");
  h.racesLoading = false;
  vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", "false");
  vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "preview");
  h.saveRaceConfirmation.mockReset();
  h.user = { uid: "u1" };
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 7, 29, 12));
  h.races = [baseRace()];
  h.workouts = [run];
  h.patchRaces.mockReset().mockImplementation((updater: (races: Race[]) => Race[]) => {
    h.races = updater(h.races);
  });
  h.createRace.mockReset().mockResolvedValue("created");
  h.updateRace.mockReset().mockResolvedValue(undefined);
  h.deleteRace.mockReset().mockResolvedValue(undefined);
  h.setActiveRace.mockReset().mockResolvedValue(undefined);
  h.associateRunWithRace.mockReset().mockResolvedValue(undefined);
  h.disassociateRunFromRace.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("Races redesign (TW-03B-09)", () => {
  const races = (): Race[] => [
    baseRace({ id: "half", name: "Harbor Half", raceDate: "2026-10-10", isActive: true, targetPaceSecondsPerMile: 485, location: "Harbor District" }),
    baseRace({
      id: "river", name: "River 10K", raceDate: "2026-07-11", raceDistance: "10K", result: "47:40",
      targetPaceSecondsPerMile: 460, actualRunId: "w9", actualRunDate: "2026-07-11T08:00:00.000Z",
      actualRunDistanceMiles: 6.26, actualRunDurationSeconds: 2861, actualRunAvgPace: 457,
    }),
    baseRace({ id: "autumn", name: "Autumn 5K", raceDate: "2026-06-01", raceDistance: "5K", result: "22:40" }),
  ];

  it("points the goal race to Plan Insights without showing a prediction", async () => {
    h.races = races();
    await mount();
    const card = container.querySelector<HTMLElement>("#race-half")!;
    expect(card.getAttribute("aria-label")).toBe("Harbor Half");
    expect(card.textContent).toContain("Race predictions are shown in Plan Insights only when the evidence qualifies. None is shown here.");
    expect(card.querySelector('a[href="/plan-insights"]')?.textContent).toBe("View Plan Insights");
    expect(card.textContent).toContain("8:05/mi");
    expect(card.querySelector('button[aria-label="Edit Harbor Half"]')).toBeTruthy();
    expect(card.querySelector('button[aria-label="Delete Harbor Half"]')).toBeTruthy();
    expect(container.querySelector('section[aria-label="Past races"]')?.hasAttribute("hidden")).toBe(true);
  });

  it("keeps official, recorded and owner-entered results distinct on past races", async () => {
    h.races = races();
    await mount();
    clickContaining("Past · 2");
    const river = container.querySelector<HTMLElement>("#race-river")!;
    expect(river.textContent).toContain("Official finish—Not confirmed");
    expect(river.textContent).toContain("Recorded run47:41");
    expect(river.textContent).toContain("Entered result47:40Owner-entered · not verified");
    expect(river.querySelector('a[href="/runs/w9"]')?.textContent).toBe("Open recorded run");
    const autumn = container.querySelector<HTMLElement>("#race-autumn")!;
    expect(autumn.textContent).toContain("No run linked yet");
    expect(autumn.textContent).toContain("Entered result22:40");
  });

  it("uses the validated current finish for both past race tiles and distance summaries", async () => {
    const { race: saved } = confirmedRaceFixture({ id: "confirmed", date: "2026-06-01", seconds: 7800, availableAt: "2026-06-02T12:00:00Z" });
    correctRaceFixture(saved, { finishSeconds: 7542, timeBasis: "gun", timingReconciliation: "Synthetic result corrected using official timing." }, "2026-06-03T12:00:00Z");
    saved.result = "1:55:00";
    h.races = [saved, baseRace({ id: "invalid", raceDate: "2026-07-01", confirmationHistory: null })];
    await mount();
    clickContaining("Past · 2");
    const card = container.querySelector<HTMLElement>("#race-confirmed")!;
    expect(card.textContent).toContain("Official finish2:05:42Gun time · Verified result");
    expect(card.textContent).toContain("Recorded run2:10:00");
    expect(card.textContent).toContain("Entered result1:55:00Owner-entered · not verified");
    expect(container.querySelector("#race-invalid")?.textContent).toContain("Saved confirmation is invalid");
    expect(container.querySelector('section[aria-label="Results by distance"]')?.textContent).toContain("2:05:42Official finish");
  });

  it("labels each result's source in results by distance", async () => {
    h.races = races();
    await mount();
    clickContaining("Past · 2");
    const table = container.querySelector<HTMLElement>('section[aria-label="Results by distance"]')!;
    const rows = Array.from(table.querySelectorAll("tbody tr")).map((row) => row.textContent);
    expect(rows).toEqual([
      "5K22:40Entered · not verified · Autumn 5K22:40Entered · not verified1 entered",
      "10K47:41Recorded run · River 10K47:41Recorded run1 recorded",
    ]);
    expect(table.textContent).not.toContain("Half Marathon");
  });

  it("never ranks a faster entered result above a recorded run (TW-03B-10)", async () => {
    h.races = [...races(), baseRace({ id: "lake", name: "Lake 10K", raceDate: "2026-05-02", raceDistance: "10K", result: "45:00" })];
    await mount();
    clickContaining("Past · 3");
    const table = container.querySelector<HTMLElement>('section[aria-label="Results by distance"]')!;
    const tenK = Array.from(table.querySelectorAll("tbody tr")).find((row) => row.querySelector("th")?.textContent === "10K")!;
    const [latest, best, count] = Array.from(tenK.querySelectorAll("td")).map((cell) => cell.textContent);
    expect(latest).toBe("47:41Recorded run · River 10K");
    expect(best).toBe("47:41Recorded run · other sources not compared");
    expect(count).toBe("1 recorded · 1 entered");
    expect(tenK.textContent).not.toContain("45:00");
  });

  it("repeats every results-by-distance value, labelled, in the phone layout", async () => {
    h.races = [...races(), baseRace({ id: "lake", name: "Lake 10K", raceDate: "2026-05-02", raceDistance: "10K", result: "45:00" })];
    await mount();
    clickContaining("Past · 3");
    const section = container.querySelector<HTMLElement>('section[aria-label="Results by distance"]')!;
    const phone = Array.from(section.querySelectorAll("li")).map((item) => ({
      distance: item.querySelector("h3")?.textContent,
      labels: Array.from(item.querySelectorAll("dt"), (node) => node.textContent),
      values: Array.from(item.querySelectorAll("dd"), (node) => node.textContent),
    }));
    const table = Array.from(section.querySelectorAll("tbody tr"), (row) => ({
      distance: row.querySelector("th")?.textContent,
      labels: ["Latest", "Best", "Results"],
      values: Array.from(row.querySelectorAll("td"), (node) => node.textContent),
    }));
    expect(phone).toHaveLength(2);
    expect(phone).toEqual(table);
    expect(section.querySelector("ul")?.classList.contains("sm:hidden")).toBe(true);
    expect(section.querySelector("table")?.parentElement?.classList.contains("hidden")).toBe(true);
  });

  it("gives the race dialog modal semantics, named fields and Escape-as-Cancel (TW-03B-10)", async () => {
    await mount();
    const opener = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Add Race")!;
    act(() => { opener.focus(); opener.click(); });
    await flush();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent?.trim()).toBe("Add Race");
    for (const name of ["Race Name", "Race Date", "Location", "Target Pace", "Link Workout", "Training Plan", "Result", "Notes"]) {
      const label = Array.from(dialog.querySelectorAll("label")).find((candidate) => candidate.textContent?.replace("*", "").trim() === name);
      expect(label && document.getElementById(label.htmlFor), `field ${name}`).toBeTruthy();
    }
    expect(dialog.textContent).toContain("Shown as owner-entered and not verified.");
    expect(dialog.textContent).not.toContain("official finish time");
    const half = Array.from(dialog.querySelectorAll("button[aria-pressed]")).find((button) => button.textContent === "Half Marathon")!;
    act(() => (half as HTMLButtonElement).click());
    expect(half.getAttribute("aria-pressed")).toBe("true");
    const goal = dialog.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(document.getElementById(goal.getAttribute("aria-labelledby")!)?.textContent).toBe("Set as Goal Race");
    expect(goal.getAttribute("aria-checked")).toBe("false");
    act(() => goal.click());
    expect(goal.getAttribute("aria-checked")).toBe("true");
    act(() => { dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(h.createRace).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  });
});
