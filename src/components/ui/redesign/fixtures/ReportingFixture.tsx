"use client";

import { useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { decodeQualifiedWorkoutSummary } from "@/lib/garmin/readQualifiedWorkoutSummary";
import {
  createQualifiedWorkoutDetailScope,
  selectQualifiedWorkoutDetailPresentation,
} from "@/utils/reporting/qualifiedWorkoutDetail";
import { QualifiedWorkoutFacts } from "../QualifiedWorkoutFacts";
import {
  MetricCard, ReportingChart, ReportingDialog, ReportingHeading, ReportingPeriodSelector,
  ReportingSection, ReportingStatus, ReportingTable,
} from "../ReportingPrimitives";
import { ReportingShell } from "../ReportingShell";
import styles from "../reporting.module.css";

const scenarios = {
  Mature: { source: "Garmin", evenings: [7.8, 8.1, 7.6, 7.9, 8, 7.4, 8.3], facts: {
    startUtc: "2026-06-01T11:00:00.000Z", recordedDistanceM: 8046.72, elapsedSeconds: 2500, timerSeconds: 2410,
  } },
  Early: { source: "Garmin", evenings: [null, null, null, 7.5, null, 8, 7.8], facts: { timerSeconds: 2410 } },
  Apple: { source: "Apple Health", evenings: [8, 8, 8, 8, 8, 8, null], facts: null },
  Mixed: { source: "Garmin", evenings: [7.3, 7.9, null, 8.1, 7.8, null, 7.6], facts: { recordedDistanceM: 8014.53312 } },
} as const;

const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
type Scenario = keyof typeof scenarios;
type Appearance = "light" | "dark" | "system";
type Period = "week" | "weekdays";
const appearances = [{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }] as const;
const periods = [{ value: "week", label: "Full week" }, { value: "weekdays", label: "Weekdays" }] as const;
const scenarioOptions = Object.keys(scenarios).map((name) => ({ value: name as Scenario, label: name }));
const display = { distanceUnit: "mi", locale: "en-US", timeZone: "America/New_York" } as const;

/** Local component fixture, with no app provider, authentication, data transport or production route. */
export function ReportingFixture() {
  const [scenario, setScenario] = useState<Scenario>("Apple");
  const [appearance, setAppearance] = useState<Appearance>("system");
  const [period, setPeriod] = useState<Period>("week");
  const [pathname, setPathname] = useState("/dashboard");
  const [detail, setDetail] = useState<ReactNode>(null);
  const { source, evenings, facts } = scenarios[scenario];
  const nights = evenings.slice(0, period === "weekdays" ? 5 : 7).map((hours, index) => ({ date: days[index], hours }));
  const measured = nights.flatMap(({ hours }) => hours === null ? [] : [hours]);
  const average = measured.reduce((sum, hours) => sum + hours, 0) / measured.length;

  function openDetail() {
    const scope = createQualifiedWorkoutDetailScope({
      sessionEpoch: "fixture", workoutId: "fixture-run", associationRevision: "fixture-association",
    });
    const summary = decodeQualifiedWorkoutSummary({ summary: facts && { source: "Garmin", sport: "outdoor-running", ...facts } });
    const presentation = selectQualifiedWorkoutDetailPresentation(scope, { scope, summary }, display);
    setDetail(<>
      <MetricCard label="Effective distance" measurement={{ status: "measured", value: "5.00", unit: "mi" }} compact
        note="Owner-corrected distance used in weekly totals." />
      <QualifiedWorkoutFacts presentation={presentation} />
    </>);
  }

  return (
    <ReportingShell appearance={appearance} pathname={pathname}
      renderLink={({ item, current, onSelect }) => {
        const Icon = item.icon;
        return (
          <a href={`#${item.href}`} aria-current={current ? "page" : undefined} onClick={(event) => {
            event.preventDefault();
            setPathname(item.href);
            onSelect?.();
          }}>
            <span aria-hidden="true"><Icon size={19} /></span><span>{item.label}</span>
          </a>
        );
      }}
      toolbar={<>
        <span>Synthetic component fixture</span>
        <div className={styles.controls}>
          <ReportingPeriodSelector label="Scenario" options={scenarioOptions} value={scenario} onChange={setScenario} />
          <ReportingPeriodSelector label="Appearance" options={appearances} value={appearance} onChange={setAppearance} />
        </div>
      </>}>
      <ReportingHeading title="Weekly Dashboard" description="December 7–13, 2026 · Eastern time"
        controls={<ReportingPeriodSelector label="Reporting period" options={periods} value={period} onChange={setPeriod} />} />

      <div className={styles.metricGrid}>
        <MetricCard label="Week Score" measurement={{ status: "measured", value: 90, unit: "/ 100" }}
          note="Through Saturday" />
        <MetricCard label="Run mileage" measurement={{ status: "measured", value: "10.00", unit: "mi" }}
          note="Two effective activities" />
        <MetricCard label="Average sleep" source={source}
          measurement={{ status: "measured", value: average.toFixed(1), unit: "hr" }}
          note={`${measured.length} of ${nights.length} nights measured`} />
        <MetricCard label="Training Readiness" source="Garmin" measurement={{ status: "unqualified" }}
          note="Requires independently qualified evidence." />
      </div>

      <ReportingSection title="Training">
        <div className={styles.controls}><button type="button" onClick={openDetail}>Open run details</button></div>
        <MetricCard label="Performed strength sets" measurement={{ status: "missing" }} compact
          note="The workout has no verified exercise log." />
      </ReportingSection>

      <ReportingSection title="Recovery">
        {measured.length < nights.length && (
          <ReportingStatus state="partial" title="Partial sleep coverage" description="Missing nights appear as gaps." />
        )}
        <ReportingChart title="Main sleep by wake date" description="Duration in hours. Only measured nights are plotted."
          chart={<ResponsiveContainer width="100%" height={210} minWidth={0}>
            <LineChart data={nights} accessibilityLayer margin={{ top: 12, right: 16, bottom: 8, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--tw-border)" />
              <XAxis dataKey="date" tick={{ fill: "var(--tw-muted)" }} />
              <YAxis width={39} unit="h" tick={{ fill: "var(--tw-muted)" }} />
              <Tooltip formatter={(hours) => [`${hours} hr`, "Main sleep"]} />
              <Line type="linear" dataKey="hours" stroke="var(--tw-violet)" strokeWidth={2.5}
                isAnimationActive={false} connectNulls={false} />
            </LineChart>
          </ResponsiveContainer>}
          table={<ReportingTable caption="Sleep by wake date" columns={["Wake date", "Main sleep (hr)"]}
            rows={nights.map(({ date, hours }) => ({ id: date, label: date, cells: [hours ?? "Missing"] }))} />} />
      </ReportingSection>

      <ReportingDialog open={detail !== null} title="Outdoor run" onClose={() => setDetail(null)}>
        {detail}
      </ReportingDialog>
    </ReportingShell>
  );
}
