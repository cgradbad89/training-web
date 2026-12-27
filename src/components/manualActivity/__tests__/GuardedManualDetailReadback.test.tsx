import React, { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  uid: "synthetic-owner", id: "manual_12345678-1234-1234-1234-123456789012",
  user: { uid: "synthetic-owner", getIdToken: async () => "synthetic" },
  allOverrides: vi.fn(),
  initial: null as HealthWorkout | null, current: vi.fn(), read: vi.fn(), review: vi.fn(),
  dispatch: vi.fn(), legacy: vi.fn(), override: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: h.id }), usePathname: () => "/runs/" + h.id, useRouter: () => ({}) }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: h.user, sessionEpoch: 4, isSessionCurrent: h.current }) }));
vi.mock("@/hooks/useUnsavedChanges", () => ({ useUnsavedChanges: () => ({ showNavWarning: false, confirmNav: vi.fn(), cancelNav: vi.fn(), guardNavigation: (go: () => void) => go() }) }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  doc: (_db: unknown, ...path: string[]) => path.join("/"), getDoc: async () => ({ exists: () => false }),
  getDocFromServer: h.read, snapshotEqual: (a: unknown, b: unknown) => a === b,
}));
vi.mock("@/services/manualActivityMediationClient", () => ({ readManualActivityReview: h.review, dispatchManualActivity: h.dispatch }));
vi.mock("@/services/manualActivities", () => ({ updateManualActivity: h.legacy }));
vi.mock("@/services/healthWorkouts", async importOriginal => ({
  ...await importOriginal<typeof import("@/services/healthWorkouts")>(),
  fetchHealthWorkout: async () => h.initial, fetchHealthWorkouts: async () => [],
  fetchHealthWorkoutsInRange: async () => [], fetchLatestWorkoutId: async () => null,
}));
vi.mock("@/services/shoes", () => ({ fetchShoes: async () => [], fetchManualShoeAssignmentsMap: async () => ({}) }));
vi.mock("@/services/workoutOverrides", () => ({ fetchOverride: h.override, fetchAllOverrides: h.allOverrides }));
vi.mock("@/services/userSettings", () => ({ fetchUserSettings: async () => null }));
vi.mock("@/services/races", () => ({ fetchRaces: async () => [] }));
vi.mock("@/services/plans", () => ({ fetchPlans: async () => [] }));
vi.mock("@/services/fastFinishSplits", () => ({ hydrateFastFinishSplits: async () => ({ runs: [] }) }));

import RunDetailPage from "@/app/(app)/runs/[id]/page";
import { WorkoutDetailModal } from "@/components/WorkoutDetailModal";
import { docToHealthWorkout } from "@/services/healthWorkouts";
import { readConfirmedManualEdit } from "@/services/manualEditReadback";
import { AppDataProvider, useAppData } from "@/contexts/AppDataContext";

let appData: ReturnType<typeof useAppData>;
function Probe() {
  const current = useAppData();
  useLayoutEffect(() => { appData = current; }, [current]);
  return null;
}

const previousOverride = () => ({
  workoutId: h.id, userId: h.uid, distanceMilesOverride: 5,
  durationSecondsOverride: null, runTypeOverride: null, isExcluded: false,
  excludedAt: null, excludedReason: null, updatedAt: "2026-10-10T13:00:00Z",
});

const stored = {
  workoutId: h.id, entrySource: "manual", source: "manual", sourceName: "Manual Entry",
  activityType: "running", isRunLike: true, displayType: "Run", customTitle: "Confirmed title",
  startDate: new Date("2026-10-10T11:30:00Z"), endDate: new Date("2026-10-10T12:00:00Z"),
  updatedAt: new Date("2026-10-11T12:30:00Z"), durationSeconds: 1800, distanceMiles: 3, avgPaceSecPerMile: 600,
};
function snapshot(row?: object) {
  return { id: h.id, metadata: { fromCache: false, hasPendingWrites: false }, data: () => row };
}
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_GARMIN_GUARDED_MANUAL", "true");
  h.initial = docToHealthWorkout(h.id, { ...stored, customTitle: "Before edit" });
  h.current.mockReturnValue(true);
  h.read.mockReset();
  h.override.mockResolvedValue(previousOverride());
  h.allOverrides.mockReset().mockResolvedValue({ [h.id]: previousOverride() });
  h.review.mockResolvedValue({ workoutId: h.id, revision: "2026-10-10T12:00:00.000000000Z", input: {
    title: "Before edit", localDate: "2026-10-10", localTime: "07:30", kind: "outdoor_run",
    durationSeconds: 1800, distanceMiles: 3, notes: null, avgHeartRate: null, calories: null,
  } });
  h.dispatch.mockResolvedValue({ mode: "guarded", status: "updated" });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllEnvs(); });

function Detail({ run = true, incomingOverride = null, active = true }: {
  run?: boolean; incomingOverride?: WorkoutOverride | null; active?: boolean;
}) {
  return <AppDataProvider uid={h.uid} sessionEpoch={4} isSessionCurrent={h.current}>
    <Probe />
    {active && (run ? <RunDetailPage /> : <WorkoutDetailModal workout={h.initial!} userId={h.uid}
      override={incomingOverride} maxHr={190} restingHr={60} onClose={vi.fn()} onExcludeChange={vi.fn()} />)}
  </AppDataProvider>;
}

async function edit(run = true) {
  await act(async () => root.render(<Detail run={run} />));
  expect(container.textContent).toContain("Before edit");
  if (run) {
    expect(container.textContent).toContain("5.00");
    expect(container.textContent).toContain("Edited");
  }
  await submitEdit();
  expect(h.dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    capability: "guarded", command: expect.objectContaining({ action: "edit", workoutId: h.id }),
  }));
  expect(h.legacy).not.toHaveBeenCalled();
}

async function submitEdit() {
  const button = [...container.querySelectorAll("button")].find(b => b.title === "Edit activity" || b.textContent?.trim() === "Edit");
  await act(async () => button!.click());
  await act(async () => {
    container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it.each([true, false])("refreshes the open detail directly from the committed parent (run: %s)", async run => {
  const row = run ? stored : { ...stored, activityType: "yoga", displayType: "Yoga", isRunLike: false,
    distanceMiles: undefined, avgPaceSecPerMile: undefined };
  if (!run) {
    h.initial = docToHealthWorkout(h.id, { ...row, customTitle: "Before edit" });
    h.review.mockResolvedValue({ workoutId: h.id, revision: "2026-10-10T12:00:00.000000000Z", input: {
      title: "Before edit", localDate: "2026-10-10", localTime: "07:30", kind: "yoga",
      durationSeconds: 1800, distanceMiles: null, notes: null, avgHeartRate: null, calories: null,
    } });
  }
  const parent = snapshot(row);
  const excluded = { ...previousOverride(), isExcluded: true, distanceMilesOverride: null };
  h.read.mockResolvedValueOnce(parent).mockResolvedValueOnce(snapshot(run ? undefined : excluded)).mockResolvedValueOnce(parent);
  await edit(run);
  expect(appData.overrides[h.id] ?? null).toEqual(run ? null : excluded);
  expect(container.textContent).toContain("Confirmed title");
  expect(container.textContent).not.toContain("Before edit");
  expect(container.querySelector("form")).toBeNull();
  expect(h.read.mock.calls.map(([ref]) => ref)).toEqual(["healthWorkouts", "workoutOverrides", "healthWorkouts"]
    .map(name => "users/" + h.uid + "/" + name + "/" + h.id));
  if (run) {
    expect(h.override).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain("Edited");
    expect(container.textContent).toContain("3.00");
    expect(container.textContent).toContain("10:00");
    expect(container.textContent).not.toContain("5.00");
    expect(container.textContent).not.toContain("6:00");
  } else {
    expect(container.textContent).toContain("Restore Workout");
    expect(container.textContent).not.toContain("Exclude Workout");
    await act(async () => root.render(<Detail run={false} incomingOverride={{ ...excluded, isExcluded: false }} />));
    expect(container.textContent).toContain("Exclude Workout");
    await act(async () => root.render(<Detail run={false} />));
    expect(container.textContent).toContain("Exclude Workout");
    expect(container.textContent).not.toContain("Restore Workout");
  }
});

it("distinguishes an acknowledged edit from a conflicting readback and never resubmits", async () => {
  h.read.mockResolvedValueOnce(snapshot(stored)).mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot({ ...stored, customTitle: "Changed again" }));
  await edit();
  expect(container.textContent).toContain("Your edit was saved");
  expect(container.textContent).not.toContain("Confirmed title");
  expect(container.querySelector("form")).toBeNull();
  expect(h.dispatch).toHaveBeenCalledOnce();
  expect(appData.overrides[h.id]).toEqual(previousOverride());
});

it("does not read or publish on a failed write", async () => {
  h.dispatch.mockRejectedValueOnce(Error("Review required"));
  await edit();
  expect(container.textContent).toContain("Review required");
  expect(h.read).not.toHaveBeenCalled();
  expect(appData.overrides[h.id]).toEqual(previousOverride());
});

it.each([
  snapshot(), snapshot({ ...stored, entrySource: "healthkit" }), snapshot({ ...stored, sourceProvider: "garmin" }),
  snapshot({ ...stored, ownerUid: "foreign" }), snapshot({ ...stored, workoutId: "other" }),
  snapshot({ ...stored, activeGeneration: "g" }), snapshot({ ...stored, publicationStatus: "published" }),
  snapshot({ ...stored, publicationRevision: 1 }),
  { ...snapshot(stored), metadata: { fromCache: true, hasPendingWrites: false } },
  { ...snapshot(stored), metadata: { fromCache: false, hasPendingWrites: true } },
])("rejects an unconfirmed or unrelated parent before reading overrides %#", async parent => {
  h.read.mockResolvedValueOnce(parent);
  await expect(readConfirmedManualEdit(h.uid, h.id, new AbortController().signal, h.current)).rejects.toThrow();
  expect(h.read).toHaveBeenCalledOnce();
});
it("retires an old session between reads", async () => {
  h.read.mockImplementationOnce(async () => { h.current.mockReturnValue(false); return snapshot(stored); });
  await expect(readConfirmedManualEdit(h.uid, h.id, new AbortController().signal, h.current)).rejects.toThrow();
  expect(h.read).toHaveBeenCalledOnce();
});

it("retains an existing exclusion, but not the removed distance override", async () => {
  const parent = snapshot(stored);
  const existing = { userId: h.uid, workoutId: h.id, isExcluded: true, distanceMilesOverride: null };
  h.read.mockResolvedValueOnce(parent).mockResolvedValueOnce(snapshot(existing)).mockResolvedValueOnce(parent);
  const result = await readConfirmedManualEdit(h.uid, h.id, new AbortController().signal, h.current);
  expect(result.override).toEqual(existing);
  expect(result.workout.distanceMiles).toBe(3);
});
it("does not continue after cancellation or accept a cross-owner override", async () => {
  const controller = new AbortController();
  h.read.mockImplementationOnce(async () => { controller.abort(); return snapshot(stored); });
  await expect(readConfirmedManualEdit(h.uid, h.id, controller.signal, h.current)).rejects.toThrow();
  expect(h.read).toHaveBeenCalledOnce();
  for (const provenance of [{ userId: "another" }, { ownerUid: "another" }, { workoutId: "another" }]) {
    h.read.mockResolvedValueOnce(snapshot(stored)).mockResolvedValueOnce(snapshot(provenance));
    await expect(readConfirmedManualEdit(h.uid, h.id, new AbortController().signal, h.current)).rejects.toThrow();
  }
  expect(h.read).toHaveBeenCalledTimes(7);
});

it("keeps the default-off edit on the legacy writer and never starts guarded readback", async () => {
  vi.stubEnv("NEXT_PUBLIC_GARMIN_GUARDED_MANUAL", "");
  h.legacy.mockResolvedValueOnce({ workout: docToHealthWorkout(h.id, stored), plans: [] });
  await act(async () => root.render(<Detail />));
  await submitEdit();
  expect(h.legacy).toHaveBeenCalledOnce();
  expect(h.dispatch).not.toHaveBeenCalled();
  expect(h.read).not.toHaveBeenCalled();
  expect(appData.overrides[h.id]).toEqual(previousOverride());
  expect(container.textContent).toContain("Confirmed title");
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
it("keeps the newer shared exclusion when the final, unchanged parent read settles", async () => {
  const parent = snapshot(stored);
  const final = deferred<typeof parent>();
  h.read.mockResolvedValueOnce(parent).mockResolvedValueOnce(snapshot()).mockReturnValueOnce(final.promise);
  await act(async () => root.render(<Detail />));
  await submitEdit();
  expect(h.read).toHaveBeenCalledTimes(3);
  const newer = { ...previousOverride(), updatedAt: "2026-10-11T13:00:00Z", isExcluded: true };
  h.allOverrides.mockResolvedValue({ [h.id]: newer });
  await act(async () => { await appData.refreshOverrides(); });
  expect(container.textContent).toContain("Restore");
  await act(async () => final.resolve(parent));
  expect(container.textContent).toContain("Restore");
  expect(container.textContent).not.toContain("Confirmed title");
  expect(container.textContent).toContain("Your edit was saved");
  expect(appData.overrides[h.id]).toEqual(newer);
  expect(h.dispatch).toHaveBeenCalledOnce();
});

it("allows an equivalent committed refresh before readback and does not pin it over a subsequent change", async () => {
  const parent = snapshot(stored);
  const committed = { ...previousOverride(), distanceMilesOverride: null, updatedAt: "2026-10-11T12:30:00Z" };
  const final = deferred<typeof parent>();
  h.read.mockResolvedValueOnce(parent).mockResolvedValueOnce(snapshot(committed)).mockReturnValueOnce(final.promise);
  await act(async () => root.render(<Detail />));
  await submitEdit();
  h.allOverrides.mockResolvedValue({ [h.id]: { ...committed } });
  await act(async () => { await appData.refreshOverrides(); });
  await act(async () => final.resolve(parent));
  expect(container.textContent).toContain("Confirmed title");
  expect(container.textContent).toContain("3.00");
  const later = { ...committed, isExcluded: true, updatedAt: "2026-10-11T13:30:00Z" };
  h.allOverrides.mockResolvedValue({ [h.id]: later });
  await act(async () => { await appData.refreshOverrides(); });
  expect(container.textContent).toContain("Restore");
});

it("does not apply the readback after its detail unmounts", async () => {
  const parent = snapshot(stored);
  const final = deferred<typeof parent>();
  h.read.mockResolvedValueOnce(parent).mockResolvedValueOnce(snapshot()).mockReturnValueOnce(final.promise);
  await act(async () => root.render(<Detail />));
  await submitEdit();
  await act(async () => root.render(<Detail active={false} />));
  await act(async () => final.resolve(parent));
  expect(appData.overrides[h.id]).toEqual(previousOverride());
  expect(container.textContent).not.toContain("Confirmed title");
  expect(h.dispatch).toHaveBeenCalledOnce();
});

it.each(["unchanged", "changed", "committed"])("rechecks the revision after an unanswered guarded edit (%s)", async outcome => {
  h.dispatch.mockRejectedValueOnce(Error("Timeout"));
  await act(async () => root.render(<Detail />));
  await act(async () => [...container.querySelectorAll("button")].find(b => b.title === "Edit activity")!.click());
  const notes = container.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(notes, "Draft");
    notes.dispatchEvent(new Event("input", { bubbles:true }));
  });
  const submit = () => act(async () => {
    container.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
  });
  await submit();
  expect(container.textContent).toContain("Not confirmed");
  expect(container.querySelector("textarea")?.value).toBe("Draft");
  const command = h.dispatch.mock.calls[0][0].command;
  h.review.mockResolvedValueOnce({workoutId:h.id,
    revision:outcome === "unchanged" ? command.expectedRevision : "new",
    input:{...command.input, notes:outcome === "committed" ? "Draft" : "Different"}});
  const parent = snapshot({...stored, notes:"Draft"});
  h.read.mockResolvedValueOnce(parent).mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(parent);
  await submit();
  expect(h.review).toHaveBeenCalledTimes(2);
  expect(h.dispatch).toHaveBeenCalledTimes(outcome === "unchanged" ? 2 : 1);
  expect(!!container.querySelector("form")).toBe(outcome === "changed");
});
