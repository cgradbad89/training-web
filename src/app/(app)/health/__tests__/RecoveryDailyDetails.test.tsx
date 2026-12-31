// @vitest-environment node
import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { dayFixture, date } from "@/lib/garmin/expansion/__tests__/fixtures";
import { expansionEnabled } from "@/lib/garmin/expansion/gate";
import { mergeDailyHealth } from "@/utils/garminDailyHealthMerge";
import type { HealthMetric } from "@/services/healthMetrics";
import { HealthRecovery } from "../HealthRecovery";
import type { GarminRecoveryDayStatus } from "../garminRecovery";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function render(records: Map<string,HealthMetric>, state?: GarminRecoveryDayStatus, dayFailed = false, selected = date) {
  const html = renderToStaticMarkup(<HealthRecovery latest={date} earliest="2026-11-01" records={records}
    date={selected} dayStatus={state && (() => state)} dayFailed={dayFailed} readStatus="loaded"
    controls={null} interval={null} dateInputRef={createRef<HTMLInputElement>()} goals={null}
    onDate={() => {}} onTrends={() => {}} />);
  return html.split('aria-label="Garmin daily details"')[1]?.split("</section>")[0];
}

it("includes the seven already merged fields without turning on the expansion or calling a service", () => {
  const fetch = vi.fn(() => { throw Error("No network"); });
  vi.stubGlobal("fetch", fetch);
  expect(expansionEnabled()).toBe(false);
  const { records } = dayFixture();
  const copy = structuredClone(records.get(date)!);
  const card = render(new Map(records), "loaded");
  for (const display of ["1,345 kcal","1,721.5 kcal","22 min 30 sec","Awakenings</dt><dd>3",
    "54 bpm","14.5 / 100","13.5 breaths/min","Partial day"]) expect(card).toContain(display);
  expect(card).not.toMatch(/99 bpm|996 kcal|HRV/);
  expect(fetch).not.toHaveBeenCalled();
  expect(records.get(date)).toEqual(copy);
});

it("requires the existing Garmin switch, date cutoff and a source-aware status", () => {
  const rows = new Map(dayFixture().records);
  expect(render(rows)).toBeUndefined();
  expect(render(rows, "loaded", false, "2026-11-29")).toBeUndefined();
  expect(render(rows, "loaded", false, "2026-12-09")).toBeUndefined();
  vi.stubEnv("NEXT_PUBLIC_GARMIN_DAILY_HEALTH", "off");
  expect(render(rows, "loaded")).toBeUndefined();
});

it.each(["failed","pending","unloaded"] as const)("never reveals a cached row during %s", status => {
  const html = render(new Map(dayFixture().records), status);
  expect(html).toContain('role="status"');
  expect(html).not.toMatch(/kcal|bpm|54|breaths/);
});

it("keeps retained readings qualified, clears them on takeover or error and never fills from Apple", () => {
  const records = new Map(dayFixture().records);
  const v = records.get(date)!;
  Object.assign(v, { nap_total_mins: 0, sleep_stress_avg: 0, total_kcal: 15 });
  const html = render(records, "retained");
  for (const text of ["may be stale", "0 min", "0 / 100","conflicts with its components"]) expect(html).toContain(text);
  expect(html).not.toContain("15 kcal");
  expect(render(records, "retained", true)).not.toContain("kcal");
  expect(render(new Map(), "loaded")).toContain("No Garmin readings");
  const [apple] = mergeDailyHealth([{ ...v, syncedAt: "2026-12-08T16:00:00Z" }], [], "2026-11-30");
  expect(render(new Map([[date, apple]]), "loaded")).toContain("No Garmin readings");
});
