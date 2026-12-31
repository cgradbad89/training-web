// @vitest-environment node
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { dayFixture, date, sessionFixture } from "@/lib/garmin/expansion/__tests__/fixtures";
import { readSession } from "@/lib/garmin/expansion/session.server";
import { DailyContext } from "../DailyContext";
import { ProviderContext } from "../ProviderContext";
import { SessionContext } from "../SessionContext";

it("reports the provider date, energy components and distinct sleeping observations", () => {
  const html = renderToStaticMarkup(<DailyContext {...dayFixture()} />);
  for (const value of [date, "Partial day", "1,345 kcal", "1,721.5 kcal", "376.5 kcal", "54 bpm",
    "13.5 breaths/min", "14.5 / 100", "22 min 30 sec", "Awakenings", "refresh time"]) expect(html).toContain(value);
  expect(html).not.toMatch(/158 lb|readiness|99 bpm|HRV|996 kcal/);
});

it("distinguishes unsupported, missing, stale and failed refresh states on the same ledger", () => {
  const day = dayFixture();
  expect(renderToStaticMarkup(<DailyContext {...day} garminEnabled={false} />)).toBe("");
  expect(renderToStaticMarkup(<DailyContext {...day} date="2026-10-10" />)).toBe("");
  expect(renderToStaticMarkup(<DailyContext {...day} records={new Map()} />)).toContain("No Garmin readings");
  expect(renderToStaticMarkup(<DailyContext {...day} dayStatus={() => "retained"} />)).toContain("may be stale");
  for (const state of ["pending", "failed", "unloaded"] as const) {
    const html = renderToStaticMarkup(<DailyContext {...day} dayStatus={() => state} />);
    expect(html).toContain('role="status"');
    expect(html).not.toContain("54 bpm");
  }
});

it("does not round small positive measurements down to zero or display an inferred total", () => {
  const day = dayFixture({ napTimeSeconds: 1, awakeCount: 0 });
  Object.assign(day.records.get(date)!, { move_calories: 0.0001, total_kcal: 150 });
  const html = renderToStaticMarkup(<DailyContext {...day} />);
  expect(html).toContain("&lt;0.001 kcal");
  expect(html).toContain("1 sec");
  expect(html).toContain("conflicts");
  expect(html).not.toContain("150 kcal");
});

it("keeps set order and active weight, escapes the device label and retires a stale selection", () => {
  const { selection, original } = sessionFixture();
  original.messages.exerciseTitleMesgs = [{ exerciseCategory: 0, exerciseName: 4, wktStepName: "<script>" }];
  const session = readSession(selection, original);
  const { selected } = selection;
  const html = renderToStaticMarkup(<SessionContext session={session} selected={selected} />);
  expect(html).toContain("View 3 recorded intervals");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<script>");
  expect(html).toContain("12.5 kg");
  expect(html).toContain("0 kg");
  expect(html).toContain("94 kcal");
  expect(renderToStaticMarkup(<SessionContext session={session} selected={{ ...selected, publicationRevision: 2 }} />)).toBe("");
  expect(renderToStaticMarkup(<SessionContext session={session} />)).toBe("");
});

it("reports legacy Pilates honestly and preserves native below-zone, zero and unassigned durations", () => {
  const { selection } = sessionFixture("pilates");
  const legacy = renderToStaticMarkup(<SessionContext session={readSession(selection)} selected={selection.selected} />);
  expect(legacy).toContain("Pilates");
  expect(legacy).toContain("No verified set messages");
  expect(legacy).not.toContain("0 kg");
  const run = sessionFixture("outdoor_run");
  const html = renderToStaticMarkup(<SessionContext session={readSession(run.selection, run.original)}
    selected={run.selection.selected} />);
  expect(html).toContain("Below zone 1");
  expect(html).toContain("0 / 5");
  expect(html).toContain("5.5 s");
  expect(html).toContain("23.5 s");
  expect(html).toContain("W/kg needs verified weight");
  expect(html).not.toContain("Readiness");
});

it("never moves provider averages between dates or reveals data learned later", () => {
  const hrv = { source: "garmin" as const, sourceDate: date, averageMs: 46, observedAt: 100 };
  const respiration = { ...hrv, averageRate: 17, observedAt: 101 };
  const render = (day: string, asOf: number) => renderToStaticMarkup(
    <ProviderContext date={day} asOf={asOf} hrv={hrv} respiration={respiration} />);
  expect(render(date, 99)).toBe("");
  expect(render("2026-12-07", 101)).toBe("");
  expect(render(date, 100)).toContain("46 ms");
  expect(render(date, 100)).not.toContain("17 breaths/min");
  expect(render(date, 101)).toContain("17 breaths/min");
});
